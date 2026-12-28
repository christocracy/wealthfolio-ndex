import Decimal from "decimal.js";
import { monthName, monthNumber } from "./months";
import type { Plan, RateKind } from "./plan";

export interface MortgageMonth {
  month: number;
  /** Per year, in percent. */
  rate: string;
  interest: Decimal;
  payment: Decimal;
  lumpSum: Decimal;
  /** After the payment. */
  balance: Decimal;
}

/** A fixed rate compounds twice a year (Interest Act, section 6). A variable one is taken to compound monthly. */
export const monthlyRate = (ratePct: Decimal.Value, kind: RateKind): Decimal =>
  kind === "fixed" ? new Decimal(ratePct).div(200).plus(1).pow(new Decimal(1).div(6)).minus(1) : new Decimal(ratePct).div(1200);

/** The payment that clears a balance in a number of months. */
export const paymentFor = (balance: Decimal, rate: Decimal, months: number): Decimal =>
  rate.isZero() ? balance.div(months) : balance.times(rate).div(new Decimal(1).minus(rate.plus(1).pow(-months)));

const LONGEST = 50 * 12;
const cents = (d: Decimal) => d.toDecimalPlaces(2);

export type MortgageTerms = Pick<Plan,
  "houseAsOf" | "mortgageBalance" | "mortgagePayment" | "mortgageRate" | "mortgageKind" | "renewalMonth" | "renewalRate" | "renewalKind" | "variableStep" | "lumpSums">;

/**
 * Every payment from the month after the balance was read until it is cleared.
 * When the rate changes, the payment is set again so that the mortgage still
 * ends in the month today's payment would have ended it.
 */
export function mortgageSchedule(terms: MortgageTerms): MortgageMonth[] {
  let balance = new Decimal(terms.mortgageBalance);
  if (balance.lte(0)) return [];
  let payment = new Decimal(terms.mortgagePayment);
  const first = monthlyRate(terms.mortgageRate, terms.mortgageKind);
  const interest = balance.times(first);
  if (payment.lte(interest)) throw new Error(`The mortgage payment does not cover the interest of ${interest.toFixed(2)} a month`);
  const months = first.isZero() ? balance.div(payment).ceil().toNumber()
    : Decimal.ln(new Decimal(1).minus(interest.div(payment))).neg().div(Decimal.ln(first.plus(1))).ceil().toNumber();
  if (months > LONGEST) throw new Error("The mortgage payment would take more than 50 years to clear the balance");

  const start = monthNumber(terms.houseAsOf);
  const end = start + months;
  const renewal = terms.renewalMonth ? monthNumber(terms.renewalMonth) : Infinity;
  const renewed = start >= renewal;
  let kind = renewed ? terms.renewalKind : terms.mortgageKind;
  let annual = new Decimal(renewed ? terms.renewalRate : terms.mortgageRate);
  let rateSince = start;
  const lumps = new Map<number, Decimal>();
  for (const l of terms.lumpSums) lumps.set(monthNumber(l.month), (lumps.get(monthNumber(l.month)) ?? new Decimal(0)).plus(l.amount));

  const schedule: MortgageMonth[] = [];
  for (let month = start + 1; balance.gt(0) && month <= end + 1; month++) {
    const before = annual;
    if (month === renewal + 1) [annual, kind, rateSince] = [new Decimal(terms.renewalRate), terms.renewalKind, renewal];
    else if (kind === "variable" && (month - rateSince - 1) % 12 === 0 && month > rateSince + 1) annual = Decimal.max(0, annual.plus(terms.variableStep));
    const rate = monthlyRate(annual, kind);
    if (!annual.eq(before) || month === renewal + 1) payment = cents(paymentFor(balance, rate, Math.max(1, end - month + 1)));
    const charged = cents(balance.times(rate));
    const owed = balance.plus(charged);
    // The last payment also takes the cents left by rounding.
    const paid = month >= end || owed.lt(payment) ? owed : payment;
    const lumpSum = Decimal.min(owed.minus(paid), lumps.get(month) ?? 0);
    balance = owed.minus(paid).minus(lumpSum);
    schedule.push({ month, rate: annual.toFixed(), interest: charged, payment: paid, lumpSum, balance });
  }
  return schedule;
}

export interface MortgageScenario {
  name: string;
  /** Payment just after the renewal, or after a year when there is none. */
  payment: string;
  /** Interest paid from now until the sale, or until the mortgage ends. */
  interest: string;
  balanceAtSale: string | null;
  lastPayment: string;
}

export function mortgageScenarios(plan: Plan, start: string): MortgageScenario[] {
  const now = monthNumber(start);
  const renews = plan.renewalMonth > start;
  const shifted = (points: number): Partial<Plan> =>
    ({ renewalRate: Decimal.max(0, new Decimal(plan.renewalRate || plan.mortgageRate).plus(points)).toFixed() });
  const cases: [string, Partial<Plan>][] = [["As planned", {}]];
  if (renews) {
    cases.push(["Renewal rate 1 point lower", shifted(-1)], ["Renewal rate 2 points higher", shifted(2)]);
    if (plan.renewalKind === "fixed") cases.push(["Variable from renewal, rising 0.5 points a year", { renewalKind: "variable", variableStep: "0.5" }]);
    else cases.push(["Fixed from renewal", { renewalKind: "fixed" }]);
  }
  if (plan.lumpSums.length) cases.push(["Without lump sums", { lumpSums: [] }]);
  return cases.map(([name, change]) => {
    const schedule = mortgageSchedule({ ...plan, ...change });
    const until = plan.saleMonth ? monthNumber(plan.saleMonth) : Infinity;
    const ahead = schedule.filter((m) => m.month > now && m.month <= until);
    const shown = schedule.find((m) => m.month === (renews ? monthNumber(plan.renewalMonth) : now + 12) + 1);
    const atSale = plan.saleMonth ? schedule.find((m) => m.month === until)?.balance ?? new Decimal(0) : null;
    return {
      name, payment: (shown?.payment ?? new Decimal(0)).toFixed(2), interest: ahead.reduce((s, m) => s.plus(m.interest), new Decimal(0)).toFixed(2),
      balanceAtSale: atSale && atSale.toFixed(2), lastPayment: monthName(schedule[schedule.length - 1]!.month),
    };
  });
}
