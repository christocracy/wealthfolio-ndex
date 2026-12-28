import Decimal from "decimal.js";
import type { Flow } from "../normalization/types";
import { replay, type LedgerActivity, type LedgerState } from "../reconciliation/ledger";
import { valueState, type HoldingValue, type ValuationInput } from "../valuation/month-end";
import { daysBetween, latest, rateOn, splitFactor } from "../valuation/prices";
import { reaches } from "../workflow/schedule";

export interface PerformanceActivity extends LedgerActivity {
  flow: Flow;
  category: string;
}

export interface PerformanceInput extends Omit<ValuationInput, "activities"> {
  activities: PerformanceActivity[];
}

/** Money or securities crossing the household boundary, in CAD. Positive is money in. */
export interface ExternalFlow {
  date: string;
  amount: Decimal;
  kind: "cash" | "securities";
}

export type FeeKind = "management" | "custody" | "service" | "salesTax";

export interface Fee {
  date: string;
  /** CAD, positive when charged and negative when refunded. */
  amount: Decimal;
  kind: FeeKind;
}

/** The household at the close of one day. */
export interface Day {
  date: string;
  value: Decimal;
  /** Net external flow since the previous day here. */
  flow: Decimal;
  /** Fees and their sales tax since the previous day here. */
  fees: Decimal;
}

/** Days on which a held security had no price, so that an older one was used. When nothing had one, those days are left out. */
export interface PriceGap { security: string; priceDate: string; /** The last day it was used, or the day on which prices came back. */ until: string }

export interface History {
  days: Day[];
  flows: ExternalFlow[];
  fees: Fee[];
  gaps: PriceGap[];
}

/** Over Christmas, Toronto can be closed for four days while New York is open. */
const USUAL_PRICE_AGE = 4;

const FEE_KINDS: Record<string, FeeKind> = {
  "management-fee": "management", "custody-fee": "custody", "service-fee": "service",
  "gst-management": "salesTax", "qst-management": "salesTax", "gst-custody": "salesTax", "qst-custody": "salesTax",
  // NDEX refunds management fees under a code of their own.
  "fee-refund": "management",
};
const MONEY_IN = new Set(["DEPOSIT", "TRANSFER_IN", "CREDIT"]);

/**
 * Values the household at every market close, from its first external flow.
 * Throws when a price or rate is missing for longer than a week: a gap would look like a loss.
 */
export function dailyHistory(input: PerformanceInput): History {
  const flows = externalFlows(input);
  const fees = input.activities.flatMap((a) => {
    const kind = FEE_KINDS[a.category.replace(/^(.+-fee|[gq]st-.+)-refund$/, "$1")];
    if (!kind || !a.amount) return [];
    const amount = new Decimal(a.amount).times(MONEY_IN.has(a.type) ? -1 : 1).times(accountRate(input, a));
    return [{ date: a.date, amount, kind }];
  });
  const start = flows[0]?.date;
  if (!start) throw new Error("No money or securities came into the household, so there is no return to calculate");

  const dates = valuationDays(input, start);
  if (!dates.length) throw new Error("There are no market prices yet, so no day can be valued");
  const sorted = [...input.activities].sort((a, b) => a.date.localeCompare(b.date));
  const days: Day[] = [];
  const gaps = new Map<string, PriceGap>();
  let state: LedgerState = { cash: new Map(), units: new Map() };
  let held: HoldingValue[] = [];
  let [nextActivity, nextFlow, nextFee] = [0, 0, 0];
  const take = <T extends { date: string }>(list: T[], from: number, to: string) => {
    let end = from;
    while (end < list.length && list[end]!.date <= to) end++;
    return end;
  };
  fees.sort((a, b) => a.date.localeCompare(b.date));
  for (const date of dates) {
    const [a, f, e] = [take(sorted, nextActivity, date), take(flows, nextFlow, date), take(fees, nextFee, date)];
    if (a > nextActivity) state = replay(sorted.slice(nextActivity, a), state);
    const valued = valueState(input, state, date);
    if (valued.missing.length) throw new Error(`${date} cannot be valued. Missing: ${valued.missing.join("; ")}`);
    // After days on which nothing had a price, what was held before them is named.
    const isLate = days.length > 0 && daysBetween(days.at(-1)!.date, date) > USUAL_PRICE_AGE;
    for (const { security, priceDate } of isLate ? held : valued.holdings)
      if (daysBetween(priceDate, date) > USUAL_PRICE_AGE) gaps.set(`${security}|${priceDate}`, { security, priceDate, until: date });
    held = valued.holdings;
    days.push({ date, value: valued.close, flow: total(flows.slice(nextFlow, f)), fees: total(fees.slice(nextFee, e)) });
    [nextActivity, nextFlow, nextFee] = [a, f, e];
  }
  return { days, flows, fees, gaps: [...gaps.values()] };
}

export const total = (items: { amount: Decimal }[]): Decimal => items.reduce((s, i) => s.plus(i.amount), new Decimal(0));

/**
 * Every day any held security traded. Exchanges close on different holidays, so
 * a price may be a day old. What is booked on a weekend at the end of a month, or
 * of the reports, gets a day of its own, unless prices are missing before it.
 * Otherwise a deposit would count in one month, and what it is worth in the next.
 */
function valuationDays({ prices, activities, coveredTo }: PerformanceInput, start: string): string[] {
  const inPeriod = (d: string) => d >= start && d <= coveredTo;
  const traded = [...new Set([...prices.values()].flatMap((p) => p.map((d) => d.date)))].filter(inPeriod).sort();
  const lastOf = new Map(traded.map((d) => [d.slice(0, 7), d]));
  const after = activities.map((a) => a.date).filter((d) => {
    const last = lastOf.get(d.slice(0, 7));
    return inPeriod(d) && last !== undefined && d > last && reaches(last, d);
  });
  return [...new Set([...traded, ...after])].sort();
}

function externalFlows(input: PerformanceInput): ExternalFlow[] {
  return input.activities.filter((a) => a.flow === "external").map((a): ExternalFlow => {
    const sign = MONEY_IN.has(a.type) ? 1 : -1;
    if (!a.security) return { date: a.date, amount: new Decimal(a.amount ?? 0).times(accountRate(input, a)).times(sign), kind: "cash" };
    // Securities count at their market value that day, whatever they once cost.
    const key = `${a.security.symbol}@${a.security.venue}`;
    const days = input.prices.get(key);
    const day = latest(days, a.date);
    const rate = day && rateOn(input.rates, day.currency, a.date);
    if (!day || !rate) throw new Error(`${key} was transferred on ${a.date} but has no price or exchange rate for that day`);
    const amount = new Decimal(a.quantity!).times(day.close).times(splitFactor(days, input.splits, key, a.date)).times(rate);
    return { date: a.date, amount: amount.times(sign), kind: "securities" };
  }).sort((a, b) => a.date.localeCompare(b.date));
}

function accountRate(input: PerformanceInput, a: PerformanceActivity): Decimal {
  const currency = input.accountCurrency.get(a.accountId);
  const rate = currency && rateOn(input.rates, currency, a.date);
  if (!rate) throw new Error(`No ${currency ?? "currency or"} exchange rate for ${a.date}`);
  return rate;
}
