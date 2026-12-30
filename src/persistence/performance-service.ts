import Decimal from "decimal.js";
import { securityLabel } from "../normalization/types";
import { dailyHistory, total, type Day, type ExternalFlow, type Fee, type FeeKind, type PriceGap } from "../performance/daily";
import { compareMonths, comparePeriods, type MonthComparison, type PeriodComparison } from "../performance/ndex";
import {
  annualize, dayReturns, link, linkBy, maxDrawdown, percent, rollingYears, volatility, xirr, type Drawdown, type Grouping,
} from "../performance/returns";
import type { PriceCheck } from "../valuation/price-check";
import type { Progress } from "./import-service";
import { readPortfolio, type ValuationHost } from "./valuation-service";

/** Percentages are strings with two decimals; amounts are CAD. */
export interface Measures {
  finalValue: string;
  /** Over the whole period. */
  twr: string;
  /** Per year; null for less than a year. */
  twrAnnual: string | null;
  /** Money-weighted return per year; null for less than a year. */
  xirr: string | null;
  drawdown: { pct: string; peak: string; trough: string };
  volatility: string | null;
}

export interface YearSummary {
  year: string;
  opening: string;
  cashIn: string;
  cashOut: string;
  securities: string;
  gain: string;
  closing: string;
  fees: Record<FeeKind, string>;
  feesTotal: string;
}

export interface PerformanceResult {
  from: string;
  to: string;
  rateSource: string;
  own: Measures;
  /** Return before fees minus return after fees, in percentage points. */
  feeDrag: string;
  /** Fees per year as a share of the average daily value. */
  feeRate: string;
  dates: string[];
  values: string[];
  /** Net money put in so far, each day. */
  invested: string[];
  years: YearSummary[];
  returns: Record<Grouping | "rolling", { period: string; pct: string }[]>;
  months: MonthComparison[];
  periods: PeriodComparison[];
  priceProblems: PriceCheck[];
  gaps: PriceGap[];
  warnings: string[];
}

export async function calculatePerformance(host: ValuationHost, progress: Progress = () => {}): Promise<PerformanceResult> {
  const { reports, input, warnings, priceChecks } = await readPortfolio(host, progress);
  progress("Valuing every trading day");
  const history = withReasons(() => dailyHistory(input), warnings);
  const { days } = history;
  const [first, last] = [days[0]!, days[days.length - 1]!];
  // When the newest prices are late, what moved after them is not in any value yet.
  const [flows, fees] = [history.flows.filter((f) => f.date <= last.date), history.fees.filter((f) => f.date <= last.date)];
  // Prices from after the reports count here. When a month ends with a holiday, they show that no more will come for it.
  const priced = [...input.prices.values()].map((p) => p[p.length - 1]?.date ?? "").sort().pop() ?? "";
  const through = priced < input.coveredTo ? priced : input.coveredTo;

  const own = measure(days, flows);
  const returns = dayReturns(days);
  const list = (m: Map<string, Decimal>) => [...m].map(([period, f]) => ({ period, pct: percent(f) }));
  const averageValue = days.reduce((s, d) => s.plus(d.value), new Decimal(0)).div(days.length);
  const years = new Decimal(Date.parse(last.date) - Date.parse(first.date)).div(365 * 86_400_000);
  let invested = new Decimal(0);

  return {
    from: first.date, to: last.date, rateSource: input.rates.source, own,
    feeDrag: link(dayReturns(days, "before")).minus(link(returns)).times(100).toFixed(2),
    feeRate: years.gt(0) ? total(fees).div(averageValue).div(years).times(100).toFixed(2) : "0.00",
    dates: days.map((d) => d.date), values: days.map((d) => d.value.toFixed(2)),
    invested: days.map((d) => (invested = invested.plus(d.flow)).toFixed(2)),
    years: summarizeYears(days, flows, fees),
    returns: { month: list(linkBy(returns, "month")), quarter: list(linkBy(returns, "quarter")), year: list(linkBy(returns, "year")), rolling: list(rollingYears(returns)) },
    months: compareMonths(history, reports.months, through),
    periods: reports.returns ? comparePeriods(history, reports.months, reports.returns, through) : [],
    warnings, gaps: history.gaps, priceProblems: priceChecks.filter((p) => p.status !== "agrees"),
  };
}

/** One sentence that names each security once, or nothing. */
export function gapWarning(gaps: PriceGap[]): string[] {
  const named = [...new Set(gaps.map((g) => g.security))].map((security) => {
    const own = gaps.filter((g) => g.security === security);
    const { priceDate, until } = own[own.length - 1]!;
    return `${securityLabel(security)} ${own.length > 1 ? `${own.length} times, last ` : ""}after ${priceDate}, until ${until}`;
  });
  return named.length ? [`Some days have no market price, and returns around them can be off: ${named.join("; ")}`] : [];
}

/** A warning can hold the reason for a failure, such as a host that is not approved. */
function withReasons<T>(work: () => T, warnings: string[]): T {
  try {
    return work();
  } catch (e) {
    throw new Error([e instanceof Error ? e.message : String(e), ...warnings].join(". "));
  }
}

function measure(days: Day[], flows: ExternalFlow[]): Measures {
  const [first, last] = [days[0]!, days[days.length - 1]!];
  const returns = dayReturns(days);
  const growth = link(returns);
  const annual = annualize(growth, first.date, last.date);
  const rate = xirr(flows, { date: last.date, amount: last.value });
  const worst: Drawdown = maxDrawdown(first.date, returns);
  return {
    finalValue: last.value.toFixed(2), twr: percent(growth), twrAnnual: annual && percent(annual),
    xirr: annual && rate && percent(rate), drawdown: { pct: percent(worst.factor), peak: worst.peak, trough: worst.trough },
    volatility: volatility(returns)?.times(100).toFixed(1) ?? null,
  };
}

function summarizeYears(days: Day[], flows: ExternalFlow[], fees: Fee[]): YearSummary[] {
  let opening = new Decimal(0);
  // Every figure is rounded before it is added up, so that each column agrees with its total to the cent.
  const sum = (items: { amount: Decimal }[]) => total(items).toDecimalPlaces(2);
  return [...new Set(days.map((d) => d.date.slice(0, 4)))].map((year) => {
    const inYear = <T extends { date: string }>(items: T[]) => items.filter((i) => i.date.startsWith(year));
    const cash = inYear(flows).filter((f) => f.kind === "cash");
    const closing = inYear(days).pop()!.value.toDecimalPlaces(2);
    const [cashIn, cashOut] = [sum(cash.filter((f) => f.amount.gt(0))), sum(cash.filter((f) => f.amount.lt(0)))];
    const securities = sum(inYear(flows).filter((f) => f.kind === "securities"));
    const paid = inYear(fees);
    const kind = (k: FeeKind) => sum(paid.filter((f) => f.kind === k));
    const [management, custody, service, salesTax] = [kind("management"), kind("custody"), kind("service"), kind("salesTax")];
    const summary: YearSummary = {
      year, opening: opening.toFixed(2), cashIn: cashIn.toFixed(2), cashOut: cashOut.toFixed(2), securities: securities.toFixed(2),
      gain: closing.minus(opening).minus(cashIn).minus(cashOut).minus(securities).toFixed(2), closing: closing.toFixed(2),
      fees: { management: management.toFixed(2), custody: custody.toFixed(2), service: service.toFixed(2), salesTax: salesTax.toFixed(2) },
      feesTotal: management.plus(custody).plus(service).plus(salesTax).toFixed(2),
    };
    opening = closing;
    return summary;
  });
}
