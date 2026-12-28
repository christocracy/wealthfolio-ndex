import { EXAMPLE_PLAN, type Plan } from "../../src/retirement/plan";

/** An invented household with no growth, inflation, tax or pensions, so that each test adds only what it is about. */
export const START = "2030-06";
export const plain = (change: Partial<Plan> = {}): Plan => ({
  ...EXAMPLE_PLAN, birthMonth: "1970-06", retirementAge: "65", planToAge: "85", spendingMode: "amount", spendingBefore: "0", spendingAfter: "0",
  returnPct: "0", feePct: "0", inflationPct: "0", homeGrowthPct: "0", saleCostPct: "0",
  taxCorporate: "0", taxRrsp: "0", taxNonRegistered: "0", taxPension: "0", growthTaxCorporate: "0", growthTaxNonRegistered: "0", oasYears: "0", ...change,
});
/** The same household with everything switched on. */
export const full = (change: Partial<Plan> = {}): Plan => ({
  ...EXAMPLE_PLAN, birthMonth: "1970-06", retirementAge: "62", planToAge: "92", spendingMode: "amount", spendingBefore: "60000", spendingAfter: "50000",
  contribution: "40000", houseAsOf: "2030-03", homeValue: "800000", saleMonth: "2038-09", replacementValue: "350000",
  mortgageBalance: "300000", mortgagePayment: "2100", mortgageRate: "4", renewalMonth: "2032-03", renewalRate: "5",
  lumpSums: [{ month: "2031-05", amount: "20000" }], qpp65: "1000", spouseBirthMonth: "1972-02", spouseQpp65: "600", ...change,
});
export const POOLED = { corporate: "700000", nonRegistered: "150000", rrsp: "250000", tfsa: "90000" };
