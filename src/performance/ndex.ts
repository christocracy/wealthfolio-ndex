import Decimal from "decimal.js";
import type { MonthlyPerformanceRow, RorSummary } from "../ingestion/types";
import { monthName, monthNumber } from "../retirement/months";
import { lastDay, lastWeekday, reaches } from "../workflow/schedule";
import type { ExternalFlow, Fee, History } from "./daily";
import { dayReturns, link, linkBy, modifiedDietz, percent, type DayReturn } from "./returns";

export interface MonthComparison {
  month: string;
  /** As NDEX printed it: after fees. */
  ndex: string;
  /** Calculated here from daily values, after fees. Null unless they reach from one end of the month to the other. */
  own: string | null;
  difference: string | null;
  /** NDEX's formula on NDEX's values and the imported cash flows. Shows whether the method is understood. */
  method: string | null;
}

export interface PeriodComparison {
  label: string;
  firstMonth: string;
  lastMonth: string;
  /** NDEX's monthly returns, linked. Null when some of the period's months were not imported. */
  ndexAfterFees: string | null;
  ownAfterFees: string;
  /** From NDEX's summary page. */
  ndexBeforeFees: string;
  /** NDEX's formula with every fee and its sales tax treated as a withdrawal. Null for the same reason. */
  methodBeforeFees: string | null;
  ownBeforeFees: string;
}

const inMonth = <T extends { date: string }>(items: T[], month: string) => items.filter((i) => i.date.startsWith(month));

/** One month under NDEX's formula, on NDEX's own opening value and gain. */
function ndexMethod(m: MonthlyPerformanceRow, flows: ExternalFlow[], fees: Fee[] = []): Decimal | null {
  const month = m.period;
  const charged = inMonth(fees, month);
  const paid = charged.reduce((s, f) => s.plus(f.amount), new Decimal(0));
  const outflows = charged.map((f) => ({ date: f.date, amount: f.amount.neg() }));
  return modifiedDietz(month, new Decimal(m.beginningValue), paid.plus(m.change), [...inMonth(flows, month), ...outflows], new Decimal(m.netFlows));
}

/** Whether the value at a month's close is known. `through` is the last day with both transactions and prices, but prices can be missing before it too. */
const closes = ({ days }: History, through: string) => (month: string): boolean => {
  const end = lastDay(month);
  const valued = days.findLast((d) => d.date <= end);
  // Before the first day, nothing was held.
  return !valued || (lastWeekday(end) <= through && reaches(valued.date, end));
};

export function compareMonths(history: History, months: MonthlyPerformanceRow[], through: string): MonthComparison[] {
  const own = linkBy(dayReturns(history.days), "month");
  const isKnown = closes(history, through);
  return months.map((m) => {
    const mine = isKnown(monthName(monthNumber(m.period) - 1)) && isKnown(m.period) ? own.get(m.period) : undefined;
    const method = ndexMethod(m, history.flows);
    return {
      month: m.period, ndex: m.returnPct, own: mine ? percent(mine) : null,
      difference: mine ? new Decimal(percent(mine)).minus(m.returnPct).toFixed(2) : null,
      method: method && percent(method),
    };
  });
}

export function comparePeriods(history: History, months: MonthlyPerformanceRow[], summary: RorSummary, through: string): PeriodComparison[] {
  const last = summary.endingDate.slice(0, 7);
  const isKnown = closes(history, through);
  const [after, before] = [dayReturns(history.days), dayReturns(history.days, "before")];
  return summary.periods.flatMap((p) => {
    // Each period starts at the close of its beginning month.
    const start = p.beginningDate.slice(0, 7);
    const length = monthNumber(last) - monthNumber(start);
    const inPeriod = (month: string) => month > start && month <= last;
    const own = (returns: DayReturn[]) => returns.filter((r) => inPeriod(r.date.slice(0, 7)));
    if (!isKnown(start) || !isKnown(last) || !own(after).length) return [];
    // NDEX prints periods over a year as a rate per year; the others are plain totals.
    const inPercent = (f: Decimal) => percent(length > 12 ? f.pow(new Decimal(12).div(length)) : f);
    // Money can have come in after the period began. NDEX has no return for the months before that.
    const first = history.flows[0]!.date.slice(0, 7);
    const rows = months.filter((m) => inPeriod(m.period) && m.period >= first);
    const linked = (factorOf: (m: MonthlyPerformanceRow) => Decimal | null) => {
      const factors = rows.map(factorOf).filter((f) => f !== null);
      // The return report can cover fewer months than the summary, which also comes with the position report.
      return factors.length === Math.min(length, monthNumber(last) - monthNumber(first) + 1) ? inPercent(factors.reduce((f, m) => f.times(m), new Decimal(1))) : null;
    };
    return [{
      label: length > 12 ? `${p.label}, per year` : p.label,
      firstMonth: monthName(monthNumber(start) + 1), lastMonth: last,
      ndexAfterFees: linked((m) => new Decimal(m.returnPct).div(100).plus(1)),
      ownAfterFees: inPercent(link(own(after))),
      ndexBeforeFees: p.returnPct,
      methodBeforeFees: linked((m) => ndexMethod(m, history.flows, history.fees)),
      ownBeforeFees: inPercent(link(own(before))),
    }];
  });
}
