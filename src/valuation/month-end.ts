import Decimal from "decimal.js";
import { securityLabel } from "../normalization/types";
import { replay, type LedgerActivity, type LedgerState } from "../reconciliation/ledger";
import { latest, rateOn, splitFactor, type PriceBook, type RateBook, type Split } from "./prices";

export interface ReportedMonth {
  period: string; // YYYY-MM
  endingValue: string;
}

export interface HoldingValue {
  security: string;
  units: string;
  /** Close per unit held that day, in its own currency. */
  price: string;
  priceDate: string;
  currency: string;
  rate: string;
  value: string;
}

export interface CashValue { currency: string; amount: string; rate: string; value: string }

/**
 * - within: NDEX's value lies between the day's lowest and highest prices
 * - outside: it does not, so units, prices or rates are wrong somewhere
 * - incomplete: something could not be priced, so no comparison is made
 */
export type MonthStatus = "within" | "outside" | "incomplete";

export interface MonthEnd {
  period: string;
  /** Last day of the month with a market price. */
  date: string;
  reported: string;
  /** Null when anything is missing: a partial total would look like a loss. */
  rebuilt: string | null;
  low: string | null;
  high: string | null;
  difference: string | null;
  differencePct: string | null;
  status: MonthStatus;
  /** What is missing, in words. */
  missing: string[];
  holdings: HoldingValue[];
  cash: CashValue[];
}

export interface ValuationInput {
  activities: LedgerActivity[];
  /** Account id -> ledger currency. */
  accountCurrency: Map<string, string>;
  prices: PriceBook;
  rates: RateBook;
  splits: Split[];
  /** Transactions are complete up to this date. */
  coveredTo: string;
}

const lastDayOf = (period: string): string => {
  const [year, month] = period.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
};

/** NDEX values the last business day, which is the last day any holding traded. */
export function lastTradingDay(prices: PriceBook, period: string): string | null {
  const end = lastDayOf(period);
  let day: string | null = null;
  for (const days of prices.values()) {
    const d = latest(days, end)?.date;
    if (d?.startsWith(period) && (!day || d > day)) day = d;
  }
  return day;
}

/** Everything held on a date, at that date's prices. */
export const valueOn = (input: ValuationInput, date: string) =>
  valueState(input, replay(input.activities.filter((a) => a.date <= date)), date);

/** The same, for holdings that were already worked out. */
export function valueState(
  input: Pick<ValuationInput, "accountCurrency" | "prices" | "rates" | "splits">, state: LedgerState, date: string,
) {
  const { prices, rates, splits } = input;
  const missing: string[] = [];
  const holdings: HoldingValue[] = [];
  const cash: CashValue[] = [];
  let [low, close, high] = [new Decimal(0), new Decimal(0), new Decimal(0)];

  const byCurrency = new Map<string, Decimal>();
  for (const [account, amount] of state.cash) {
    const currency = input.accountCurrency.get(account);
    if (!currency) throw new Error(`No currency for account ${account}`);
    byCurrency.set(currency, (byCurrency.get(currency) ?? new Decimal(0)).plus(amount));
  }
  for (const [currency, amount] of byCurrency) {
    if (amount.isZero()) continue;
    const rate = rateOn(rates, currency, date);
    if (!rate) { missing.push(`${currency} exchange rate`); continue; }
    const value = amount.times(rate);
    cash.push({ currency, amount: amount.toFixed(), rate: rate.toFixed(), value: value.toFixed(2) });
    [low, close, high] = [low.plus(value), close.plus(value), high.plus(value)];
  }

  const units = new Map<string, Decimal>();
  for (const held of state.units.values())
    for (const [key, n] of held) units.set(key, (units.get(key) ?? new Decimal(0)).plus(n));
  for (const [security, n] of [...units].sort(([a], [b]) => a.localeCompare(b))) {
    if (n.isZero()) continue;
    const day = latest(prices.get(security), date);
    if (!day) { missing.push(`price of ${n.toFixed()} units of ${securityLabel(security)}`); continue; }
    const rate = rateOn(rates, day.currency, date);
    if (!rate) { missing.push(`${day.currency} exchange rate`); continue; }
    const factor = splitFactor(prices.get(security), splits, security, date);
    const worth = (price: Decimal) => n.times(price).times(factor).times(rate);
    holdings.push({
      security, units: n.toFixed(), price: day.close.times(factor).toDecimalPlaces(4).toFixed(), priceDate: day.date,
      currency: day.currency, rate: rate.toFixed(), value: worth(day.close).toFixed(2),
    });
    [low, close, high] = [low.plus(worth(day.low)), close.plus(worth(day.close)), high.plus(worth(day.high))];
  }
  return { holdings, cash, missing: [...new Set(missing)], low, close, high };
}

/** NDEX prints whole dollars. */
const ROUNDING = new Decimal("0.5");

export function compareMonthEnds(input: ValuationInput, months: ReportedMonth[]): MonthEnd[] {
  return months.map(({ period, endingValue }) => {
    const reported = new Decimal(endingValue);
    const date = lastTradingDay(input.prices, period);
    const empty = {
      period, date: date ?? lastDayOf(period), reported: endingValue, rebuilt: null, low: null, high: null,
      difference: null, differencePct: null, status: "incomplete" as const, holdings: [], cash: [],
    };
    if (!date) return { ...empty, missing: ["a price from the last week of the month"] };
    if (date > input.coveredTo) return { ...empty, missing: [`transactions after ${input.coveredTo}`] };
    const v = valueOn(input, date);
    if (v.missing.length) return { ...empty, holdings: v.holdings, cash: v.cash, missing: v.missing };
    const difference = v.close.minus(reported);
    const within = reported.gte(v.low.minus(ROUNDING)) && reported.lte(v.high.plus(ROUNDING));
    return {
      period, date, reported: endingValue, rebuilt: v.close.toFixed(2), low: v.low.toFixed(2), high: v.high.toFixed(2),
      difference: difference.toFixed(2),
      differencePct: reported.isZero() ? null : difference.div(reported).times(100).toFixed(3),
      status: within ? "within" : "outside", missing: [], holdings: v.holdings, cash: v.cash,
    };
  });
}
