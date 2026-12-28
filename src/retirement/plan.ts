import Decimal from "decimal.js";
import { isMonth, monthNumber } from "./months";
import { FIGURES } from "./pensions";

export const OWNERS = ["Personal", "Spouse", "Joint", "OpCo", "HoldCo"] as const;
export type Owner = (typeof OWNERS)[number];
export const CORPORATIONS = ["OpCo", "HoldCo"] as const;

/** Where money sits decides how much of it is left after tax. */
export const POOLS = ["nonRegistered", "corporate", "rrsp", "tfsa"] as const;
export type Pool = (typeof POOLS)[number];

export type RateKind = "fixed" | "variable";

/** Typed in by the user from the accountant's figures. Never calculated, and never used in a calculation. */
export interface CorporateBalance {
  owner: (typeof CORPORATIONS)[number];
  asOf: string; // YYYY-MM-DD
  cda: string;
  grip: string;
  eligibleRdtoh: string;
  nonEligibleRdtoh: string;
}

/** Every assumption, as typed. Amounts are CAD, percentages are per year. */
export interface Plan {
  birthMonth: string;
  retirementAge: string;
  planToAge: string;
  /** "amount": after-tax spending. "rate": a share of the portfolio at retirement, before tax. Both rise with inflation. */
  spendingMode: "amount" | "rate";
  spendingBefore: string;
  spendingAfter: string;
  withdrawalRate: string;
  contribution: string;
  contributionPool: Pool;
  returnPct: string;
  feePct: string;
  inflationPct: string;
  badYear1: string;
  badYear2: string;
  taxCorporate: string;
  taxRrsp: string;
  taxNonRegistered: string;
  taxPension: string;
  growthTaxCorporate: string;
  growthTaxNonRegistered: string;
  firstPool: Pool;
  /** Month the house value and mortgage balance refer to. */
  houseAsOf: string;
  homeValue: string;
  homeGrowthPct: string;
  /** Empty when the house is kept. */
  saleMonth: string;
  saleCostPct: string;
  replacementValue: string;
  mortgageBalance: string;
  mortgagePayment: string;
  mortgageRate: string;
  mortgageKind: RateKind;
  renewalMonth: string;
  renewalRate: string;
  renewalKind: RateKind;
  /** Points added to a variable rate every 12 months. */
  variableStep: string;
  lumpSums: { month: string; amount: string }[];
  qpp65: string;
  qppAge: string;
  oasAge: string;
  oasYears: string;
  oasLostPct: string;
  /** Empty when there is no spouse to include. */
  spouseBirthMonth: string;
  spouseQpp65: string;
  spouseQppAge: string;
  spouseOasAge: string;
  spouseOasYears: string;
  spouseOasLostPct: string;
  /** Full pension at 65, per month. */
  oasMonthly: string;
  targets: string[];
  /** Wealthfolio account id -> owner. */
  owners: Record<string, Owner>;
  balances: CorporateBalance[];
}

/**
 * Starting values. Those in EXAMPLES are illustrations and say nothing about
 * the user, so the screen lists them until they are changed.
 */
export const EXAMPLE_PLAN: Plan = {
  birthMonth: "", retirementAge: "65", planToAge: "95",
  spendingMode: "rate", spendingBefore: "", spendingAfter: "", withdrawalRate: "4",
  contribution: "0", contributionPool: "corporate",
  // FP Canada and Institute of Financial Planning, 2026: 60% equities near 6.5%, 40% fixed income at 3.2%, inflation 2.1%, homes 3.1%.
  returnPct: "5.2", feePct: "1", inflationPct: "2.1", badYear1: "-20", badYear2: "-10",
  taxCorporate: "40", taxRrsp: "40", taxNonRegistered: "10", taxPension: "35", growthTaxCorporate: "20", growthTaxNonRegistered: "15",
  firstPool: "nonRegistered",
  houseAsOf: "", homeValue: "0", homeGrowthPct: "3.1", saleMonth: "", saleCostPct: "5", replacementValue: "0",
  mortgageBalance: "0", mortgagePayment: "0", mortgageRate: "0", mortgageKind: "fixed",
  renewalMonth: "", renewalRate: "", renewalKind: "fixed", variableStep: "0", lumpSums: [],
  qpp65: "0", qppAge: "65", oasAge: "65", oasYears: "40", oasLostPct: "0",
  spouseBirthMonth: "", spouseQpp65: "0", spouseQppAge: "65", spouseOasAge: "65", spouseOasYears: "40", spouseOasLostPct: "0",
  oasMonthly: FIGURES.oasMonthly, targets: ["1000000", "2000000", "5000000", "10000000"], owners: {}, balances: [],
};

export const EXAMPLES: Partial<Record<keyof Plan, string>> = {
  retirementAge: "retirement age", withdrawalRate: "withdrawal rate", returnPct: "investment return", feePct: "investment fees",
  taxCorporate: "tax on corporate withdrawals", taxRrsp: "tax on RRSP withdrawals", taxNonRegistered: "tax on non-registered withdrawals",
  taxPension: "tax on pensions", growthTaxCorporate: "tax on corporate growth", growthTaxNonRegistered: "tax on non-registered growth",
  qpp65: "your QPP pension",
};

/** Assumptions still at their example value, in words. */
export const stillExamples = (plan: Plan): string[] =>
  (Object.keys(EXAMPLES) as (keyof Plan)[])
    .filter((k) => plan[k] === EXAMPLE_PLAN[k] && !(k === "withdrawalRate" && plan.spendingMode === "amount"))
    .map((k) => EXAMPLES[k]!);

export const isNumber = (text: string): boolean => /^-?\d+(\.\d+)?$/.test(text);
/** Accepts "$1,234.50" and "1 234,50 $" as people type them. */
export function cleanNumber(text: string): string {
  const t = text.replace(/[$%\s\u00a0\u202f]/g, "").replace("−", "-");
  return /,\d{1,2}$/.test(t) && !t.includes(".") ? t.replace(/,(?=\d{3})/g, "").replace(",", ".") : t.replace(/,/g, "");
}

type Range = [label: string, min: number, max: number];
const NUMBERS: Partial<Record<keyof Plan, Range>> = {
  retirementAge: ["Retirement age", 18, 100], planToAge: ["Plan until age", 30, 120], withdrawalRate: ["Withdrawal rate", 0, 100],
  contribution: ["Yearly contributions", 0, 1e9], returnPct: ["Investment return", -20, 30], feePct: ["Investment fees", 0, 10],
  inflationPct: ["Inflation", -5, 20], badYear1: ["First bad year", -90, 0], badYear2: ["Second bad year", -90, 0],
  taxCorporate: ["Tax on corporate withdrawals", 0, 90], taxRrsp: ["Tax on RRSP withdrawals", 0, 90],
  taxNonRegistered: ["Tax on non-registered withdrawals", 0, 90], taxPension: ["Tax on pensions", 0, 90],
  growthTaxCorporate: ["Tax on corporate growth", 0, 90], growthTaxNonRegistered: ["Tax on non-registered growth", 0, 90],
  homeValue: ["House value", 0, 1e9], homeGrowthPct: ["House price growth", -20, 20], saleCostPct: ["Selling costs", 0, 30],
  replacementValue: ["Next home", 0, 1e9], mortgageBalance: ["Mortgage balance", 0, 1e9], mortgagePayment: ["Mortgage payment", 0, 1e7],
  mortgageRate: ["Mortgage rate", 0, 25], variableStep: ["Yearly change in a variable rate", -5, 5],
  qpp65: ["QPP at 65", 0, 5000], qppAge: ["QPP starting age", 60, 72], oasAge: ["OAS starting age", 65, 70],
  oasYears: ["Years in Canada", 0, 40], oasLostPct: ["OAS lost to the recovery tax", 0, 100], oasMonthly: ["Full OAS pension", 0, 5000],
};
const SPOUSE: Partial<Record<keyof Plan, Range>> = {
  spouseQpp65: ["Spouse's QPP at 65", 0, 5000], spouseQppAge: ["Spouse's QPP starting age", 60, 72], spouseOasAge: ["Spouse's OAS starting age", 65, 70],
  spouseOasYears: ["Spouse's years in Canada", 0, 40], spouseOasLostPct: ["Spouse's OAS lost to the recovery tax", 0, 100],
};
const SPENDING: Partial<Record<keyof Plan, Range>> = {
  spendingBefore: ["Spending before the sale", 0, 1e8], spendingAfter: ["Spending after the sale", 0, 1e8],
};
const WHOLE = new Set<keyof Plan>(["retirementAge", "planToAge", "qppAge", "oasAge", "spouseQppAge", "spouseOasAge"]);

/** What stops the projection, in words. `start` is the month the projection begins from. */
export function planProblems(plan: Plan, start: string): string[] {
  const problems: string[] = [];
  const check = (ranges: Partial<Record<keyof Plan, Range>>) => {
    for (const [key, [label, min, max]] of Object.entries(ranges) as [keyof Plan, Range][]) {
      const text = plan[key] as string;
      if (!isNumber(text)) problems.push(`${label}: enter a number`);
      else if (Number(text) < min || Number(text) > max) problems.push(`${label}: must be between ${min.toLocaleString("en-CA")} and ${max.toLocaleString("en-CA")}`);
      else if (WHOLE.has(key) && !Number.isInteger(Number(text))) problems.push(`${label}: use a whole number`);
    }
  };
  check(NUMBERS);
  if (plan.spouseBirthMonth) check(SPOUSE);
  if (plan.spendingMode === "amount") check(plan.saleMonth ? SPENDING : { spendingBefore: ["Yearly spending", 0, 1e8] });
  const month = (label: string, text: string, future: boolean) => {
    if (!isMonth(text)) problems.push(`${label}: enter a year and month, such as ${future ? start : "1975-04"}`);
    else if (future && text <= start) problems.push(`${label}: must be after ${start}`);
    else if (!future && text > start) problems.push(`${label}: cannot be after ${start}`);
  };
  month("Your birth month", plan.birthMonth, false);
  if (plan.spouseBirthMonth) month("Your spouse's birth month", plan.spouseBirthMonth, false);
  const [home, mortgage] = [plan.homeValue, plan.mortgageBalance].map((v) => isNumber(v) && Number(v) > 0);
  if (home || mortgage) month("Date of the house and mortgage figures", plan.houseAsOf, false);
  if (plan.saleMonth) {
    if (!home) problems.push("House sale: enter the value of the house");
    month("House sale", plan.saleMonth, true);
  }
  if (mortgage) {
    if (plan.renewalMonth) {
      if (!isMonth(plan.renewalMonth)) problems.push("Mortgage renewal: enter a month");
      if (!isNumber(plan.renewalRate) || Number(plan.renewalRate) < 0 || Number(plan.renewalRate) > 25) problems.push("Rate after renewal: must be between 0 and 25");
    }
    for (const l of plan.lumpSums) {
      if (!isNumber(l.amount) || Number(l.amount) <= 0) problems.push("Lump sums: enter an amount above zero");
      month("Lump sums", l.month, true);
    }
  }
  if (plan.targets.some((t) => !isNumber(t) || Number(t) <= 0)) problems.push("Milestones: enter amounts above zero");
  if (!problems.length) {
    const age = (monthNumber(start) - monthNumber(plan.birthMonth)) / 12;
    if (Number(plan.planToAge) <= Math.max(age, Number(plan.retirementAge))) problems.push("Plan until age: must be later than today and than retirement");
  }
  return [...new Set(problems)];
}

/** Reads a saved or imported plan. Unknown fields and wrong types are refused, so a typo cannot pass unnoticed. */
export function readPlan(json: string): Plan {
  const raw: unknown = JSON.parse(json);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("This file does not hold a retirement plan");
  for (const [key, value] of Object.entries(raw)) {
    const example = EXAMPLE_PLAN[key as keyof Plan];
    if (example === undefined) throw new Error(`Unknown field "${key}"`);
    if (typeof value !== typeof example || Array.isArray(value) !== Array.isArray(example)) throw new Error(`"${key}" has the wrong type. Numbers go in quotes`);
  }
  const plan = { ...EXAMPLE_PLAN, ...(raw as Partial<Plan>) };
  const oneOf = (key: string, value: string, allowed: readonly string[]) => {
    if (!allowed.includes(value)) throw new Error(`"${key}" must be one of ${allowed.join(", ")}`);
  };
  oneOf("spendingMode", plan.spendingMode, ["amount", "rate"]);
  for (const k of ["contributionPool", "firstPool"] as const) oneOf(k, plan[k], POOLS);
  for (const k of ["mortgageKind", "renewalKind"] as const) oneOf(k, plan[k], ["fixed", "variable"]);
  for (const o of Object.values(plan.owners)) oneOf("owners", o, OWNERS);
  const strings = (o: unknown, keys: string[]) => typeof o === "object" && o !== null && keys.every((k) => typeof (o as Record<string, unknown>)[k] === "string");
  if (!plan.targets.every((t) => typeof t === "string")) throw new Error(`"targets" must be amounts in quotes`);
  if (!plan.lumpSums.every((l) => strings(l, ["month", "amount"]))) throw new Error(`"lumpSums" needs a month and an amount in quotes`);
  for (const b of plan.balances) {
    if (!strings(b, ["owner", "asOf", "cda", "grip", "eligibleRdtoh", "nonEligibleRdtoh"])) throw new Error(`"balances" has a missing field`);
    oneOf("balances", b.owner, CORPORATIONS);
  }
  return plan;
}

export const balanceProblem = (b: CorporateBalance): string | null =>
  !/^\d{4}-\d\d-\d\d$/.test(b.asOf) || Number.isNaN(Date.parse(b.asOf)) ? "Enter the date of the balances"
    : [b.cda, b.grip, b.eligibleRdtoh, b.nonEligibleRdtoh].every(isNumber) ? null : "Enter a number for each balance, or 0";

export const taxOn = (plan: Plan, pool: Pool): Decimal =>
  new Decimal({ corporate: plan.taxCorporate, rrsp: plan.taxRrsp, nonRegistered: plan.taxNonRegistered, tfsa: "0" }[pool]).div(100);
