import Decimal from "decimal.js";
import type { Snapshot } from "../analytics/snapshot";
import { calculateRetirement, type Household, type RetirementResult } from "../persistence/retirement-service";
import { monthName, monthNumber } from "../retirement/months";
import { cleanNumber, planProblems, stillExamples, type Plan } from "../retirement/plan";

/** Assumptions an assistant may try out. Nothing is saved, and nobody's birth month can be read or changed. */
export const WHAT_IF = {
  retirementAge: "Age at retirement", planToAge: "Age the plan runs to",
  spendingMode: "\"amount\" uses spendingBefore and spendingAfter; \"rate\" uses withdrawalRate",
  spendingBefore: "After-tax spending per year until the house is sold, in today's dollars, without mortgage payments",
  spendingAfter: "After-tax spending per year after the sale, in today's dollars",
  withdrawalRate: "Yearly withdrawal before tax, in percent of the portfolio at retirement",
  contribution: "Money added per year until retirement, in today's dollars",
  returnPct: "Investment return per year before fees, in percent", feePct: "Investment fees per year, in percent", inflationPct: "Inflation per year, in percent",
  taxCorporate: "Flat tax on money taken from companies, in percent", taxRrsp: "Flat tax on RRSP withdrawals, in percent",
  taxNonRegistered: "Flat tax on non-registered withdrawals, in percent", taxPension: "Flat tax on QPP and OAS, in percent",
  homeGrowthPct: "House price growth per year, in percent", saleMonth: "Month the house is sold, as YYYY-MM, or empty to keep it",
  replacementValue: "Price of the next home, in today's dollars", renewalRate: "Mortgage rate after renewal, in percent",
  qpp65: "Own QPP pension at 65, per month", qppAge: "Age QPP starts, 60 to 72", oasAge: "Age OAS starts, 65 to 70",
  oasLostPct: "Share of OAS repaid because of income, in percent",
} as const satisfies Partial<Record<keyof Plan, string>>;
export type Changes = Partial<Record<keyof typeof WHAT_IF, string | number>>;

const STALE_DAYS = 45;
const HYPOTHETICAL = "Benchmarks are hypothetical and were chosen in hindsight. They receive the same deposits and withdrawals on the same days, reinvest dividends, and pay no commissions, advice fees or tax.";
const NOT_TAX = "Taxes are flat rates chosen by the user, not a tax calculation. Projections assume steady returns and are not advice or a forecast.";

/** Sent with every answer, so that a figure is never read without its date. */
function context(s: Snapshot, now: Date) {
  const days = Math.floor((now.getTime() - Date.parse(s.createdAt)) / 86_400_000);
  return {
    currency: s.currency, reportsThrough: s.through, calculatedAt: s.createdAt,
    ...(days > STALE_DAYS ? { warning: `These figures were calculated ${days} days ago. A newer monthly update may exist` } : {}),
  };
}

export function portfolioSummary(s: Snapshot, now: Date) {
  const { own, feeRate, years } = s.performance;
  const r = s.plan ? calculateRetirement(household(s, s.plan)) : null;
  return {
    ...context(s, now),
    investments: { value: own.finalValue, on: s.through, netMoneyIn: s.history.invested[s.history.invested.length - 1], sinceLastUpdate: s.change },
    returns: { from: s.from, to: s.through, timeWeightedPctPerYear: own.twrAnnual, moneyWeightedPctPerYear: own.xirr, feesPctPerYear: feeRate, thisYear: years[years.length - 1] },
    accountsByOwner: s.wealth && { valuedOn: s.wealth.valuedOn, groups: s.wealth.groups },
    netWorth: r ? { total: r.netWorth, home: r.home, mortgage: r.mortgage, investments: r.wealth.total, investmentsAfterFlatTax: r.wealth.afterTax } : null,
    lastUpdate: s.steps, securitiesWithDoubtfulPrices: s.priceProblems,
    notes: ["Account values on a later date than the reports use Wealthfolio's prices that day.", ...(r ? [NOT_TAX] : ["Net worth needs the retirement page to be filled in."])],
  };
}

export type By = "year" | "quarter" | "month" | "rolling";
export function investmentReturns(s: Snapshot, by: By, now: Date) {
  const p = s.performance;
  return {
    ...context(s, now), from: s.from,
    measures: { ...p.own, feeDragPoints: p.feeDrag, feesPctPerYear: p.feeRate },
    returnsAfterFees: { by, periods: p.returns[by] },
    years: p.years,
    comparedWithNdex: { months: p.months, periods: p.periods, monthEndValues: s.monthEnds },
    notes: [
      "Returns are percentages after fees unless a name says otherwise. twr is time-weighted over the whole period; xirr is money-weighted per year.",
      "NDEX's figures are as printed and are never adjusted. It uses the Modified Dietz method by month, so small differences are expected. A null means that prices or NDEX's reports do not cover the whole month or period.",
      ...(by === "rolling" ? ["Each rolling figure covers the 12 months up to its period."] : []),
      ...(s.priceProblems ? [`Prices could not be confirmed against trades for ${s.priceProblems} of the securities, which can affect these figures. The add-on names them.`] : []),
    ],
  };
}

export function benchmarkComparison(s: Snapshot, history: boolean, now: Date) {
  return {
    ...context(s, now), from: s.from, actual: s.performance.own, rebalancing: s.performance.rebalancing,
    benchmarks: s.benchmarks.map(({ values, ahead, ...b }) => ({ ...b, finalValueMinusActual: ahead })),
    ...(history ? { monthEnds: { dates: s.history.dates, actual: s.history.values, netMoneyIn: s.history.invested, benchmarks: s.benchmarks.map((b) => ({ name: b.name, values: b.values })) } } : {}),
    notes: [HYPOTHETICAL],
  };
}

export function retirementProjection(s: Snapshot, changes: Changes, now: Date) {
  if (!s.plan) return { ...context(s, now), available: false, stillNeeded: s.planMissing, notes: ["The user fills these in on the add-on's Retirement page."] };
  const asked = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, k === "saleMonth" || k === "spendingMode" ? String(v).trim() : cleanNumber(String(v))]));
  const changed = { ...s.plan, ...asked } as Plan;
  const problems = planProblems(changed, s.planStart);
  if (problems.length) throw new Error(problems.join(". "));
  return {
    ...context(s, now), available: true, startsFrom: s.planStart,
    savedPlan: outcome(s, s.plan),
    ...(Object.keys(asked).length ? { withChanges: { changes: asked, ...outcome(s, changed) } } : {}),
    stillExampleValues: stillExamples(changed),
    notes: [NOT_TAX, "Amounts are in today's dollars unless a name says otherwise. Changes are tried out here and never saved.",
      "Stress tests are chosen cases, not probabilities."],
  };
}

function household(s: Snapshot, plan: Plan): Household {
  return {
    plan, others: [], valuedOn: s.wealth?.valuedOn ?? null, start: s.planStart, warnings: [],
    accounts: (s.wealth?.groups ?? []).map((g) => ({ id: `${g.owner} ${g.type}`, name: `${g.owner} ${g.type}`, registration: g.type, value: g.value, owner: g.owner })),
  };
}

function outcome(s: Snapshot, plan: Plan) {
  const r: RetirementResult = calculateRetirement(household(s, plan));
  const base = r.scenarios[0]!.projection;
  const ageAt = (month: number) => Math.floor((month - monthNumber(plan.birthMonth)) / 12);
  const today = (v: Decimal, prices: Decimal) => v.div(prices).toFixed(0);
  return {
    assumptions: Object.fromEntries(Object.keys(WHAT_IF).map((k) => [k, plan[k as keyof typeof WHAT_IF]])),
    // The month would give away the birth month.
    netWorthNow: r.netWorth, retirementYear: monthName(base.retirementMonth).slice(0, 4),
    investmentsAtRetirement: today(base.atRetirement.investments, base.atRetirement.prices),
    scenarios: r.scenarios.map(({ name, detail, projection: p, affordable }) => ({
      name, detail, moneyLasts: p.runsOut === null ? `past age ${plan.planToAge}` : `until age ${ageAt(p.runsOut)}`,
      investmentsAtEnd: today(p.end.investments, p.end.prices), estateAfterFlatTax: today(p.end.estateAfterTax, p.end.prices), affordableSpendingPerYear: affordable,
    })),
    milestones: r.milestones.map((m) => ({ target: m.target, reachedInFutureDollars: m.investments, reachedInTodaysDollars: m.investmentsToday, netWorthReaches: m.netWorth })),
    mortgage: r.mortgages,
    pensionsPerMonthByStartAge: r.pensions.map(({ person, qpp, oas }) => ({ person, qpp, oas })),
    ...(r.oasAtRisk.length ? { warning: `From ${r.oasAtRisk[0]}, income could be high enough for some OAS to be repaid. The plan counts it in full unless oasLostPct says otherwise` } : {}),
  };
}
