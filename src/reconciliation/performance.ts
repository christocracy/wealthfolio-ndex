import Decimal from "decimal.js";
import type { ActivityReport, PerformanceReport, RorSummary } from "../ingestion/types";
import { NDEX_CODES } from "../normalization/codes";
import { monthNumber } from "../retirement/months";
import { lastDay, lastWeekday } from "../workflow/schedule";

/** Links monthly percentages into one return, in percent. */
export function compound(percents: Decimal.Value[]): Decimal {
  return percents
    .reduce<Decimal>((f, p) => f.times(new Decimal(p).div(100).plus(1)), new Decimal(1))
    .minus(1).times(100);
}

export interface MonthlyFees {
  period: string;
  /** CAD, positive. US-dollar fees are converted at the latest rate printed on or before their date. */
  fees: string;
}

const FEE_RULES = new Set(["management-fee", "custody-fee", "service-fee", "sales-tax"]);

export function monthlyFees(report: ActivityReport): MonthlyFees[] {
  const rates = report.accounts
    .flatMap((a) => a.rows).filter((r) => r.code === "FX")
    .flatMap((r) => {
      const m = /@ ?([\d.]+)$/.exec(r.description);
      return m ? [{ date: r.tradeDate, rate: m[1]! }] : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
  const rateOn = (date: string): Decimal => {
    const hit = [...rates].reverse().find((r) => r.date <= date) ?? rates[0];
    if (!hit) throw new Error("The activity report has no currency conversion to take a rate from");
    return new Decimal(hit.rate);
  };
  const byMonth = new Map<string, Decimal>();
  for (const account of report.accounts)
    for (const row of account.rows) {
      if (!FEE_RULES.has(NDEX_CODES[row.code]?.rule ?? "")) continue;
      const cad = new Decimal(row.amount).neg().times(account.currency === "USD" ? rateOn(row.tradeDate) : 1);
      const month = row.tradeDate.slice(0, 7);
      byMonth.set(month, (byMonth.get(month) ?? new Decimal(0)).plus(cad));
    }
  return [...byMonth].sort(([a], [b]) => a.localeCompare(b))
    .map(([period, fees]) => ({ period, fees: fees.toDecimalPlaces(2).toFixed() }));
}

export interface ReturnComparison {
  label: string;
  firstMonth: string;
  lastMonth: string;
  /** From NDEX's summary page. */
  summaryPct: string;
  /** NDEX's own monthly returns, linked. */
  linkedMonthlyPct: string;
  /** The monthly returns with each month's fees added back, linked. An estimate. Null when a month opens at zero, or fees are missing. */
  linkedBeforeFeesPct: string | null;
}

/**
 * Sets NDEX's two sets of returns side by side. Nothing is adjusted to agree:
 * the before-fees column is a separate estimate that tests one explanation.
 */
export function compareReturns(
  monthly: PerformanceReport, summary: RorSummary, activity?: ActivityReport,
): ReturnComparison[] {
  const fees = new Map(activity ? monthlyFees(activity).map((f) => [f.period, f.fees]) : []);
  const last = summary.endingDate.slice(0, 7);
  return summary.periods.flatMap((p) => {
    // Periods over a year are annualized on the summary, so they do not compare.
    if (p.label === "Inception") return [];
    // Each period starts at the close of its beginning month.
    const months = monthly.months.filter((m) => m.period > p.beginningDate.slice(0, 7) && m.period <= last);
    const firstMonth = months[0]?.period;
    // A return report can start later than the period, and an activity report too.
    if (!firstMonth || months.length !== monthNumber(last) - monthNumber(p.beginningDate.slice(0, 7))) return [];
    const { periodStart, periodEnd } = activity?.header ?? {};
    const hasFees = periodStart && periodEnd && periodStart <= `${firstMonth}-01` && periodEnd >= lastWeekday(lastDay(last));
    return [{
      label: p.label, firstMonth, lastMonth: last,
      summaryPct: p.returnPct,
      linkedMonthlyPct: compound(months.map((m) => m.returnPct)).toFixed(2),
      linkedBeforeFeesPct: hasFees && months.every((m) => !new Decimal(m.beginningValue).isZero())
        ? compound(months.map((m) => new Decimal(m.returnPct)
            .plus(new Decimal(fees.get(m.period) ?? 0).div(m.beginningValue).times(100)))).toFixed(2)
        : null,
    }];
  });
}
