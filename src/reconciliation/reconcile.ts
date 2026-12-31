import Decimal from "decimal.js";
import type { ActivityReport, Holding, PositionFigures, PositionReport } from "../ingestion/types";
import { securityKey, securityLabel, type NormalizationResult, type Venue } from "../normalization/types";
import { count } from "../words";
import { costTolerance, rebuiltCost, type CostOf, type Figure, type Trace } from "./book-cost";
import { asPrinted, householdUnits, replay, type LedgerState } from "./ledger";

export interface Check {
  id: string;
  label: string;
  expected: string;
  actual: string;
  difference: string;
  /** Agrees to the last digit. */
  exact: boolean;
  /** Agrees, or differs by no more than the rounding the source allows. */
  ok: boolean;
}

export interface CheckGroup {
  id: string;
  title: string;
  /** What agreement proves, and what it does not. */
  note: string;
  checks: Check[];
  /** Compares with a report that an import can do without, so a difference is shown but does not stop one. */
  isAdvisory?: true;
}

export const passed = (g: CheckGroup): boolean => g.isAdvisory === true || g.checks.every((c) => c.ok);

function check(id: string, label: string, expected: Decimal, actual: Decimal, tolerance: Decimal.Value = 0): Check {
  const difference = actual.minus(expected);
  return {
    id, label, expected: expected.toFixed(), actual: actual.toFixed(),
    difference: difference.toFixed(), exact: difference.isZero(), ok: difference.abs().lte(tolerance),
  };
}

/** Opening cash plus every raw row must equal closing cash, to the cent. */
export function reconcileRawCash(report: ActivityReport): CheckGroup {
  return {
    id: "raw-cash", title: "Cash, as printed",
    note: "Opening balance plus every row equals the closing balance. Proves no row was missed or misread.",
    checks: report.accounts.map((a) => check(
      a.accountId, `${a.label} (${a.accountId}) ${a.currency}`, new Decimal(a.closingCash),
      a.rows.reduce((s, r) => s.plus(r.amount), new Decimal(a.openingCash)))),
  };
}

/** The same balances again, from the activities that will be imported. */
export function reconcileNormalizedCash(report: ActivityReport, state: LedgerState): CheckGroup {
  return {
    id: "normalized-cash", title: "Cash, as imported",
    note: "Replays the activities to be imported under Wealthfolio's rules. Proves the mapping kept every cent.",
    checks: report.accounts.map((a) => check(
      a.accountId, `${a.label} (${a.accountId}) ${a.currency}`, new Decimal(a.closingCash),
      state.cash.get(a.accountId) ?? new Decimal(0))),
  };
}

/** Units per account from raw rows against units per account after mapping. */
export function reconcileAccountUnits(report: ActivityReport, state: LedgerState): CheckGroup {
  const checks: Check[] = [];
  for (const a of report.accounts) {
    const raw = new Map<string, Decimal>();
    for (const r of a.rows)
      if (r.symbol && r.quantity) raw.set(r.symbol, (raw.get(r.symbol) ?? new Decimal(0)).plus(r.quantity));
    const mapped = new Map<string, Decimal>();
    for (const [key, units] of state.units.get(a.accountId) ?? [])
      mapped.set(symbolOf(key), (mapped.get(symbolOf(key)) ?? new Decimal(0)).plus(units));
    for (const symbol of new Set([...raw.keys(), ...mapped.keys()])) {
      const actual = mapped.get(symbol) ?? new Decimal(0);
      const row = check(`${a.accountId}:${symbol}`, `${symbol} in ${a.label} (${a.accountId})`, raw.get(symbol) ?? new Decimal(0), actual);
      // A negative balance means a purchase or transfer is missing.
      checks.push(actual.isNegative() && !actual.isZero() ? { ...row, ok: false } : row);
    }
  }
  return {
    id: "account-units", title: "Units by account",
    note: "The position report has no account detail, so this compares printed rows with imported ones, and rejects negative holdings.",
    checks,
  };
}

const symbolOf = (key: string): string => key.slice(0, key.lastIndexOf("@"));

/** A CAD price means a Toronto listing; a US-dollar one is US unless it is a ".U" unit. */
export function positionVenue(symbol: string, priceCurrency: string): Venue {
  return priceCurrency === "CAD" || symbol.endsWith(".U") ? "CA" : "US";
}

export function reconcileHouseholdUnits(positions: PositionReport, state: LedgerState): CheckGroup {
  const actual = householdUnits(state);
  const expected = new Map(positions.positions.map((p) => [
    securityKey({ symbol: p.symbol, venue: positionVenue(p.symbol, p.priceCurrency) }), new Decimal(p.quantity)]));
  const keys = [...new Set([...expected.keys(), ...actual.keys()])].sort();
  return {
    id: "household-units", title: "Units held by the household",
    note: "Units rebuilt from transactions against the position report. Securities no longer held must come to zero.",
    checks: keys.map((k) => check(k, securityLabel(k),
      expected.get(k) ?? new Decimal(0), actual.get(k) ?? new Decimal(0))),
  };
}

/** Cash by currency, converted at the report's own rate, against its cash lines. */
export function reconcileHouseholdCash(
  positions: PositionReport, activity: ActivityReport, state: LedgerState,
): CheckGroup {
  return {
    id: "household-cash", title: "Cash held by the household",
    note: "Cash rebuilt from transactions, in CAD at the position report's exchange rate.",
    checks: positions.cash.map((line) => {
      const native = activity.accounts
        .filter((a) => a.currency === line.currency)
        .reduce((s, a) => s.plus(state.cash.get(a.accountId) ?? 0), new Decimal(0));
      return check(line.currency, line.description, new Decimal(line.marketValue),
        native.times(rateToBase(positions, line.currency)).toDecimalPlaces(2));
    }),
  };
}

/**
 * Arithmetic inside the position report itself. NDEX rounds before it adds up
 * accounts, so a printed line can differ from its share of a total by a cent.
 * One cent per line is allowed, and the difference stays visible.
 */
export const CENT = new Decimal("0.01");

export function reconcilePositionReport(report: PositionReport): CheckGroup {
  const checks: Check[] = [];
  const add = (field: "marketValue" | "bookValue" | "unrealizedGain", lines: PositionFigures[]) =>
    lines.reduce((t, d) => t.plus(d[field]), new Decimal(0));
  const details = [...report.positions, ...report.cash];
  for (const p of report.positions)
    checks.push(check(`value:${p.symbol}:${p.priceCurrency}`, `${p.symbol}: units × price × rate`, new Decimal(p.marketValue),
      new Decimal(p.quantity).times(p.price).times(rateToBase(report, p.priceCurrency)).toDecimalPlaces(2), CENT));
  for (const s of report.subtotals) {
    const lines = details.filter((d) => d.classification === s.classification);
    checks.push(
      check(`market:${s.classification}`, `${s.classification}: market value`, new Decimal(s.marketValue), add("marketValue", lines), CENT.times(lines.length)),
      check(`book:${s.classification}`, `${s.classification}: book value`, new Decimal(s.bookValue), add("bookValue", lines), CENT.times(lines.length)));
  }
  const totals = { marketValue: "Total market value", bookValue: "Total book value", unrealizedGain: "Total unrealized gain" };
  for (const field of ["marketValue", "bookValue", "unrealizedGain"] as const)
    checks.push(check(`total:${field}`, totals[field], new Decimal(report.total[field]), add(field, details), CENT.times(details.length)));
  return {
    id: "position-arithmetic", title: "Position report arithmetic",
    note: "Positions add up to their class subtotals and to the total, with subtotals kept out of the sum.",
    checks,
  };
}

/** The position report adds up all accounts. NDEX's unrealized gains list each on its own. */
export function reconcileHoldings(report: ActivityReport, holdings: Holding[], state: LedgerState): CheckGroup {
  const units = new Map<string, { label: string; expected: Decimal; actual: Decimal }>();
  const add = (accountId: string, symbol: string, field: "expected" | "actual", quantity: Decimal.Value) => {
    const key = `${accountId}:${symbol}`;
    const row = units.get(key) ?? { label: heldIn(report, accountId, symbol), expected: new Decimal(0), actual: new Decimal(0) };
    units.set(key, { ...row, [field]: row[field].plus(quantity) });
  };
  for (const h of holdings) add(h.accountId, h.symbol, "expected", h.quantity);
  for (const [accountId, held] of state.units) for (const [key, quantity] of held) if (!quantity.isZero()) add(accountId, symbolOf(key), "actual", quantity);
  return {
    id: "holdings", title: "Units held by each account", isAdvisory: true,
    note: "Units rebuilt from transactions against NDEX's unrealized gains, which list every account on its own. A difference does not stop the import.",
    checks: [...units].map(([id, { label, expected, actual }]) => check(id, label, expected, actual)),
  };
}

/**
 * What each account's units are worth on the day of both reports. A US price is converted once, and only when the account
 * is not in US dollars: an account in CAD can hold US securities, and NDEX prints their value in CAD.
 */
export function reconcileHoldingValues(report: ActivityReport, holdings: Holding[], positions: PositionReport, state: LedgerState): CheckGroup {
  const priceOf = new Map(positions.positions.map((p) => [securityKey({ symbol: p.symbol, venue: positionVenue(p.symbol, p.priceCurrency) }), p]));
  return {
    id: "holding-values", title: "Value of each holding", isAdvisory: true,
    note: "Units rebuilt from transactions, at the position report's own prices and exchange rate for the same day, against NDEX's unrealized gains. In the currency of each account. A difference does not stop the import.",
    checks: holdings.map((h) => {
      const value = [...state.units.get(h.accountId) ?? []].filter(([key]) => symbolOf(key) === h.symbol).reduce((sum, [key, units]) => {
        const line = priceOf.get(key);
        if (!line) return sum;
        const rate = line.priceCurrency === h.currency ? 1 : rateToBase(positions, line.priceCurrency).div(rateToBase(positions, h.currency));
        return sum.plus(units.times(line.price).times(rate));
      }, new Decimal(0));
      return check(`${h.accountId}:${h.symbol}`, `${heldIn(report, h.accountId, h.symbol)}, ${h.currency}`, new Decimal(h.marketValue), value.toDecimalPlaces(2), CENT);
    }),
  };
}

/** Every cost that NDEX prints for units sold or still held, against the same from the costs in Wealthfolio. */
export function reconcileBookCost(report: ActivityReport, figures: Figure[], costOf: CostOf): CheckGroup {
  return {
    id: "book-cost", title: "Book cost", isAdvisory: true,
    note: "What the units that were sold or are still held had cost, against NDEX's gains reports. A cost that was worked out from one of these figures always matches it. NDEX leaves out reinvested distributions, which Wealthfolio adds to the cost. A difference does not stop the import.",
    checks: figures.flatMap((f, i) => {
      const cost = rebuiltCost(f, costOf);
      return cost ? [check(
        `${f.accountId}:${f.symbol}:${f.sold}:${i}`, `${heldIn(report, f.accountId, f.symbol)}, ${f.sold ? `sold ${f.sold}` : "still held"}`,
        f.bookValue, cost.toDecimalPlaces(2), costTolerance(f.units))] : [];
    }),
  };
}
const heldIn = (report: ActivityReport, accountId: string, symbol: string): string =>
  `${symbol} in ${report.accounts.find((a) => a.accountId === accountId)?.label ?? "another account"} (${accountId})`;

/** Every report starts on the first day of all, so nothing may come before it. */
export function reconcileOpeningCash(report: ActivityReport): CheckGroup {
  return {
    id: "opening-cash", title: "Opening balances",
    note: "Cash that an account held before this report starts. Any would mean that earlier activities are missing.",
    checks: report.accounts.map((a) => check(a.accountId, `${a.label} (${a.accountId}) ${a.currency}`, new Decimal(a.openingCash), new Decimal(0))),
  };
}

export function rateToBase(report: PositionReport, currency: string): Decimal {
  if (currency === report.header.currency) return new Decimal(1);
  const rate = report.exchangeRates.find((r) => r.from === currency && r.to === report.header.currency);
  if (!rate) throw new Error(`The position report gives no ${currency} exchange rate`);
  return new Decimal(rate.rate);
}

export interface Reconciliation {
  groups: CheckGroup[];
  /** True when nothing contradicts the source reports. */
  ok: boolean;
  /** Checks that could not run, and why. */
  skipped: string[];
}

export function reconcile(input: {
  activity: ActivityReport;
  normalized: NormalizationResult;
  positions?: PositionReport;
  /** What NDEX's gains reports say. Those of another day than the activity report's last one are only named. */
  gains?: { trace: Trace; costOf: CostOf; holdings: Holding[] | null; holdingsDate: string | null; salesDate: string | null };
}): Reconciliation {
  const { activity, normalized, positions, gains } = input;
  const skipped: string[] = [];
  const state = replay(normalized.activities.map(asPrinted), { cash: new Map(activity.accounts.map((a) => [a.accountId, new Decimal(a.openingCash)])) });
  const groups = [reconcileOpeningCash(activity), reconcileRawCash(activity), reconcileNormalizedCash(activity, state), reconcileAccountUnits(activity, state)];
  if (!positions) skipped.push("Household units and cash: no position report was provided");
  else {
    groups.push(reconcilePositionReport(positions));
    if (positions.header.periodEnd === activity.header.periodEnd)
      groups.push(reconcileHouseholdUnits(positions, state), reconcileHouseholdCash(positions, activity, state));
    else skipped.push(
      `Household units and cash: the position report is dated ${positions.header.periodEnd} but the activity report ends ${activity.header.periodEnd}`);
  }
  if (gains) {
    const { periodStart, periodEnd } = activity.header;
    if (gains.holdings) {
      groups.push(reconcileHoldings(activity, gains.holdings, state));
      // Prices and rates of another day would show a difference that is none.
      if (positions?.header.periodEnd === periodEnd) groups.push(reconcileHoldingValues(activity, gains.holdings, positions!, state));
      else if (positions) skipped.push(`Value of each holding: the position report is dated ${positions.header.periodEnd} but the unrealized gains ${periodEnd}`);
    }
    else if (gains.holdingsDate) skipped.push(`Units held by each account: the unrealized gains are dated ${gains.holdingsDate} but the activity report ends ${periodEnd}`);
    if (gains.salesDate && gains.salesDate !== periodEnd) skipped.push(`Book cost of sales: the realized gains end ${gains.salesDate} but the activity report ends ${periodEnd}`);
    const costs = reconcileBookCost(activity, gains.trace.figures, gains.costOf);
    if (costs.checks.length) groups.push(costs);
    const alone = gains.trace.unmatched.filter((s) => s.settlementDate >= periodStart! && s.settlementDate <= periodEnd!).length;
    if (alone) skipped.push(`Book cost of ${count(alone, "sale")} in the realized gains: no single sale in the activity report has the same day, units and amount`);
  }
  return { groups, skipped, ok: groups.every(passed) && normalized.unknown.length === 0 };
}
