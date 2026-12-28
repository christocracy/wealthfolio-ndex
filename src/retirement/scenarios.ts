import Decimal from "decimal.js";
import type { Plan, Pool } from "./plan";
import { project, type Conditions, type Projection } from "./projection";

export interface Scenario {
  id: string;
  name: string;
  /** What differs from the plan. */
  detail: string;
  projection: Projection;
  /** Highest after-tax yearly spending that lasts to the plan's end, in today's dollars. Null when even none does. */
  affordable: string | null;
}

/**
 * The same returns in two orders. Two bad years are followed by an even return
 * that brings the average over retirement back to the plan's, so only the order
 * differs between "first" and "last".
 */
export function badYears(plan: Plan, retirementMonths: number): { first: Conditions; last: Conditions; other: Decimal } | null {
  if (retirementMonths < 48) return null;
  const factor = (pct: Decimal.Value) => new Decimal(pct).div(100).plus(1);
  const other = factor(plan.returnPct).pow(new Decimal(retirementMonths).div(12)).div(factor(plan.badYear1)).div(factor(plan.badYear2))
    .pow(new Decimal(12).div(retirementMonths - 24)).minus(1).times(100);
  const at = (month: number) => [plan.badYear1, plan.badYear2][Math.floor(month / 12)] ?? other;
  return { first: { returnInMonth: at }, last: { returnInMonth: (m) => at(retirementMonths - 1 - m) }, other };
}

const STEP = 100;
const HIGHEST = 2 ** 15 * STEP; // 3.3 million a year

/** Halves the range until it is within $100 a year. */
export function affordableSpending(plan: Plan, pools: Record<Pool, Decimal.Value>, start: string, conditions?: Conditions): string | null {
  const lasts = (steps: number) => {
    const amount = String(steps * STEP);
    return project({ ...plan, spendingMode: "amount", spendingBefore: amount, spendingAfter: amount }, pools, start, conditions).runsOut === null;
  };
  if (!lasts(0)) return null;
  let [low, high] = [0, HIGHEST / STEP];
  while (high - low > 1) {
    const middle = (low + high) / 2;
    if (lasts(middle)) low = middle; else high = middle;
  }
  return String(low * STEP);
}

export function runScenarios(plan: Plan, pools: Record<Pool, Decimal.Value>, start: string): Scenario[] {
  const add = (text: string, points: number) => new Decimal(text).plus(points).toFixed();
  const base = project(plan, pools, start);
  const bad = badYears(plan, base.months[base.months.length - 1]!.month - base.retirementMonth + 1);
  const twoYears = `${plan.badYear1}% then ${plan.badYear2}%`.replace(/-/g, "−");
  const cases: { id: string; name: string; detail: string; change?: Partial<Plan>; conditions?: Conditions }[] = [
    { id: "base", name: "Your plan", detail: `${plan.returnPct}% a year before fees, every year` },
    { id: "low", name: "Lower returns", detail: "2 points less every year", change: { returnPct: add(plan.returnPct, -2) } },
    ...(bad ? [
      { id: "bad-first", name: "Bad years first", detail: `${twoYears} at retirement, then ${bad.other.toFixed(1)}% a year. Same average as your plan`, conditions: bad.first },
      { id: "bad-last", name: "Same bad years last", detail: "The same returns in reverse order", conditions: bad.last },
    ] : []),
    { id: "crash", name: "Crash without a rebound", detail: `${twoYears} at retirement, then your plan's return`,
      conditions: { returnInMonth: (m) => [plan.badYear1, plan.badYear2][Math.floor(m / 12)] ?? null } },
    { id: "inflation", name: "Higher inflation", detail: "2 points more every year, with the same investment return", change: { inflationPct: add(plan.inflationPct, 2) } },
    ...(plan.saleMonth ? [{ id: "keep-house", name: "Keep the house", detail: "No sale, and spending stays at the level before it", change: { saleMonth: "", spendingAfter: plan.spendingBefore } }] : []),
  ];
  return cases.map(({ id, name, detail, change = {}, conditions }) => {
    const changed = { ...plan, ...change };
    return { id, name, detail, projection: id === "base" ? base : project(changed, pools, start, conditions), affordable: affordableSpending(changed, pools, start, conditions) };
  });
}
