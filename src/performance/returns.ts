import Decimal from "decimal.js";
import { daysBetween } from "../valuation/prices";
import { lastDay, reaches } from "../workflow/schedule";
import type { Day } from "./daily";

const ONE = new Decimal(1);
const ZERO = new Decimal(0);

/** A return as a growth factor: 1.02 is a gain of 2%. */
export interface DayReturn { date: string; factor: Decimal }

export const percent = (factor: Decimal): string => factor.minus(1).times(100).toFixed(2);
export const link = (returns: DayReturn[]): Decimal => returns.reduce((f, r) => f.times(r.factor), ONE);

/**
 * True time-weighted return: each day stands alone, so the size and timing of
 * deposits do not matter. A day's flow counts from its close, which is the
 * price that securities transferred in are valued at.
 */
export function dayReturns(days: Pick<Day, "date" | "value" | "flow" | "fees">[], fees: "after" | "before" = "after"): DayReturn[] {
  return days.slice(1).flatMap((d, i) => {
    const opening = days[i]!.value;
    if (opening.lte(0)) return [];
    const earned = d.value.minus(d.flow).plus(fees === "before" ? d.fees : 0);
    return [{ date: d.date, factor: earned.div(opening) }];
  });
}

export type Grouping = "month" | "quarter" | "year";
export const periodOf = (date: string, by: Grouping): string =>
  by === "month" ? date.slice(0, 7) : by === "year" ? date.slice(0, 4)
    : `${date.slice(0, 4)} Q${Math.ceil(Number(date.slice(5, 7)) / 3)}`;

export function linkBy(returns: DayReturn[], by: Grouping): Map<string, Decimal> {
  const out = new Map<string, Decimal>();
  for (const r of returns) out.set(periodOf(r.date, by), (out.get(periodOf(r.date, by)) ?? ONE).times(r.factor));
  return out;
}

/**
 * Linked returns of every 12 full months, keyed by the last one. The month the
 * money arrived is never full, and the latest one may still be running.
 */
export function rollingYears(returns: DayReturn[]): Map<string, Decimal> {
  const months = [...linkBy(returns, "month")].slice(1);
  const last = returns[returns.length - 1]?.date;
  if (last && !reaches(last, lastDay(last.slice(0, 7)))) months.pop();
  return new Map(months.slice(11).map(([month], i) =>
    [month, months.slice(i, i + 12).reduce((f, [, x]) => f.times(x), ONE)]));
}

const daysIn = (month: string): number => {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, number, 0)).getUTCDate();
};

export function annualize(factor: Decimal, from: string, to: string): Decimal | null {
  const days = daysBetween(from, to);
  // Stretching a short period to a year would exaggerate it.
  return days < 365 || factor.lte(0) ? null : factor.pow(new Decimal(365).div(days));
}

export interface Drawdown { factor: Decimal; peak: string; trough: string }

export function maxDrawdown(start: string, returns: DayReturn[]): Drawdown {
  let [level, high, peak] = [ONE, ONE, start];
  let worst: Drawdown = { factor: ONE, peak: start, trough: start };
  for (const r of returns) {
    level = level.times(r.factor);
    if (level.gt(high)) [high, peak] = [level, r.date];
    else if (level.div(high).lt(worst.factor)) worst = { factor: level.div(high), peak, trough: r.date };
  }
  return worst;
}

/** Standard deviation of daily returns, scaled to a year of 252 trading days. */
export function volatility(returns: DayReturn[]): Decimal | null {
  if (returns.length < 20) return null;
  const mean = returns.reduce((s, r) => s.plus(r.factor), ZERO).div(returns.length);
  const squares = returns.reduce((s, r) => s.plus(r.factor.minus(mean).pow(2)), ZERO);
  return squares.div(returns.length - 1).sqrt().times(new Decimal(252).sqrt());
}

interface DatedAmount { date: string; amount: Decimal }

/**
 * Money-weighted return per year, as a factor: the one rate that turns every
 * deposit and withdrawal into the final value. Null when no rate does.
 */
export function xirr(flows: DatedAmount[], end: DatedAmount): Decimal | null {
  const byDate = new Map<string, Decimal>();
  for (const f of flows) if (f.date <= end.date) byDate.set(f.date, (byDate.get(f.date) ?? ZERO).plus(f.amount));
  const terms = [...byDate].map(([date, amount]) => ({ amount, years: new Decimal(daysBetween(date, end.date)).div(365) }));
  if (!terms.some((t) => t.years.gt(0) && !t.amount.isZero())) return null;
  const missedBy = (rate: Decimal) => terms.reduce((s, t) => s.plus(t.amount.times(rate.pow(t.years))), ZERO).minus(end.amount);
  let [low, high] = [new Decimal("0.01"), new Decimal(11)];
  const rising = missedBy(low).lt(0);
  if (rising === missedBy(high).lt(0)) return null;
  while (high.minus(low).gt("1e-9")) {
    const middle = low.plus(high).div(2);
    if (missedBy(middle).lt(0) === rising) low = middle; else high = middle;
  }
  return low.plus(high).div(2);
}

/**
 * Modified Dietz: gain over the opening value plus each flow, weighted by the
 * share of the month it was there. This is how NDEX gets the monthly return it
 * calls time-weighted. A month that opens at zero uses the net flow instead.
 */
export function modifiedDietz(
  month: string, opening: Decimal, gain: Decimal, flows: DatedAmount[], netFlow: Decimal,
): Decimal | null {
  const length = daysIn(month);
  const weighted = flows.reduce((s, f) => s.plus(f.amount.times(length - Number(f.date.slice(8, 10))).div(length)), ZERO);
  const base = opening.isZero() ? netFlow : opening.plus(weighted);
  return base.lte(0) ? null : gain.div(base).plus(1);
}
