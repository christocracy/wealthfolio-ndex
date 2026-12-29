import Decimal from "decimal.js";
import type { Holding, RealizedSale } from "../ingestion/types";
import type { CostSource, NormalizationResult, NormalizedActivity } from "../normalization/types";
import type { LedgerState } from "./ledger";

/**
 * NDEX prints what the units that were sold, or are still held, had cost. That is
 * the weighted average of everything the account paid for the security, with
 * commissions and without reinvested distributions. So the cost of a transfer that
 * arrived without one follows from such a figure, if it is the only transfer in it.
 */
export interface PrintedCosts {
  sales: (RealizedSale & { sha256: string })[];
  /** What the accounts hold after the last activity. Null without a list from that day. */
  holdings: (Holding & { sha256: string })[] | null;
}

/** A position in one security in one account, by where its units came from. */
interface Position {
  units: Decimal;
  /** What the account paid for those that it bought. */
  bought: Decimal;
  /** Which part of each transfer is still here. Each has a cost of its own. */
  parts: Map<string, Decimal>;
  /** Whether that accounts for every unit. */
  isTraced: boolean;
}

/** A cost that NDEX prints, next to the position that its units were a part of. */
export interface Figure {
  source: CostSource;
  bookValue: Decimal;
  units: Decimal;
  position: Position;
  accountId: string;
  symbol: string;
  /** Null for what is still held. */
  sold: string | null;
}

export interface Trace {
  figures: Figure[];
  /** Tickers of which NDEX lists other units than the activities add up to. */
  differing: ReadonlySet<string>;
  /** Printed sales that no single sale among the activities stands for. */
  unmatched: RealizedSale[];
}

const ZERO = new Decimal(0);
const EMPTY = (): Position => ({ units: ZERO, bought: ZERO, parts: new Map(), isTraced: true });
const positionKey = (accountId: string, symbol: string) => `${accountId}|${symbol}`;
const symbolOf = (key: string) => key.slice(key.indexOf("|") + 1);

/** Follows every position through its activities, and finds the position behind each cost that NDEX prints. */
export function tracePrinted(activities: NormalizedActivity[], printed: PrintedCosts, opening: LedgerState["units"] = new Map()): Trace {
  const positions = new Map<string, Position>();
  // What was held before the first activity has a cost that nothing here tells.
  for (const [accountId, held] of opening)
    for (const [key, units] of held) if (!units.isZero()) positions.set(positionKey(accountId, key.slice(0, key.lastIndexOf("@"))), { ...EMPTY(), units, isTraced: false });
  const figures: Figure[] = [];
  const { matched, unmatched } = matchSales(activities, printed.sales);
  const sent = new Map<string, { part: Position; currency: string }>();
  const currencies = new Map(activities.map((a) => [a.accountId, a.currency]));

  for (const a of inOrder(activities)) {
    const { accountId } = a;
    const { symbol } = a.security!;
    const key = positionKey(accountId, symbol);
    const position = positions.get(key) ?? EMPTY();
    positions.set(key, position);
    const units = new Decimal(a.quantity!);
    if (a.type === "SPLIT") position.units = position.units.plus(units);
    else if (a.type === "BUY") join(position, { ...EMPTY(), units, bought: new Decimal(a.amount!) });
    else if (a.type === "TRANSFER_IN") {
      const from = a.transferGroup ? sent.get(a.transferGroup) : undefined;
      if (!a.transferGroup) join(position, { ...EMPTY(), units, parts: new Map([[a.id, new Decimal(1)]]) });
      // Nothing tells which rate NDEX uses for the cost when the two accounts are not in one currency.
      else join(position, from?.currency === a.currency ? from.part : { ...EMPTY(), units, isTraced: false });
    } else {
      const line = matched.get(a);
      if (line && position.isTraced && units.lte(position.units))
        figures.push({
          source: { report: "realized-gains", sha256: line.sha256, page: line.page }, bookValue: new Decimal(line.bookValue),
          units, position: { ...position }, accountId, symbol, sold: a.date,
        });
      const part = take(position, units);
      if (a.transferGroup) sent.set(a.transferGroup, { part, currency: a.currency });
    }
  }

  const differing = new Set<string>();
  const listed = new Map<string, Decimal>();
  for (const h of printed.holdings ?? []) {
    const key = positionKey(h.accountId, h.symbol);
    const position = positions.get(key);
    // An account that the activity report leaves out says nothing about the others.
    if (currencies.has(h.accountId) || opening.has(h.accountId)) listed.set(key, new Decimal(h.quantity).plus(listed.get(key) ?? 0));
    if (position?.isTraced && position.units.eq(h.quantity) && !position.units.isZero() && h.currency === currencies.get(h.accountId))
      figures.push({
        source: { report: "unrealized-gains", sha256: h.sha256, page: h.page }, bookValue: new Decimal(h.bookValue),
        units: position.units, position, accountId: h.accountId, symbol: h.symbol, sold: null,
      });
  }
  if (printed.holdings)
    for (const key of new Set([...positions.keys(), ...listed.keys()]))
      if (!(positions.get(key)?.units ?? ZERO).eq(listed.get(key) ?? ZERO)) differing.add(symbolOf(key));
  return { figures, differing, unmatched };
}

/** The line of the realized gains for each sale. They print no ticker, and the name of a security can change from one report to the next. */
function matchSales(activities: NormalizedActivity[], sales: PrintedCosts["sales"]) {
  // NDEX's gain is the cash of the sale less this cost, so the two add up to that cash, to the cent.
  const keyOf = (accountId: string, settled: string, units: Decimal.Value, cash: Decimal.Value, currency: string): string =>
    [accountId, settled, new Decimal(units).abs().toFixed(), new Decimal(cash).toFixed(2), currency].join("|");
  const sold = new Map<string, NormalizedActivity[]>();
  for (const a of activities.filter((x) => x.type === "SELL")) {
    const key = keyOf(a.accountId, a.sources[0]!.settlementDate, a.quantity!, a.amount!, a.currency);
    sold.set(key, [...(sold.get(key) ?? []), a]);
  }
  const matched = new Map<NormalizedActivity, PrintedCosts["sales"][number]>();
  const unmatched: RealizedSale[] = [];
  for (const s of sales) {
    const alike = sold.get(keyOf(s.accountId, s.settlementDate, s.quantity, new Decimal(s.bookValue).plus(s.gain), s.currency)) ?? [];
    // Two securities can be sold on the same terms. Then nothing tells which cost belongs to which.
    const next = new Set(alike.map((a) => a.security!.symbol)).size === 1 && alike.find((a) => !matched.has(a));
    if (next) matched.set(next, s);
    else unmatched.push(s);
  }
  return { matched, unmatched };
}

function join(position: Position, part: Position): void {
  position.units = position.units.plus(part.units);
  position.bought = position.bought.plus(part.bought);
  position.parts = new Map(position.parts);
  for (const [id, share] of part.parts) position.parts.set(id, share.plus(position.parts.get(id) ?? 0));
  position.isTraced &&= part.isTraced;
}

/** Takes units out at the average cost, and returns them. */
function take(position: Position, units: Decimal): Position {
  const isShort = units.gt(position.units);
  const share = isShort || position.units.isZero() ? new Decimal(1) : units.div(position.units);
  const scaled = (by: Decimal) => ({ bought: position.bought.times(by), parts: new Map([...position.parts].map(([id, part]) => [id, part.times(by)])) });
  const part = { ...scaled(share), units, isTraced: position.isTraced && !isShort };
  const left = position.units.minus(units);
  // With nothing left, whatever comes next starts a new average.
  Object.assign(position, left.isZero() ? EMPTY() : { ...scaled(new Decimal(1).minus(share)), units: left, isTraced: part.isTraced });
  return part;
}

/** By day, and within a day as NDEX lists them. A split comes first, and units leave one account before they arrive in another. */
function inOrder(activities: NormalizedActivity[]): NormalizedActivity[] {
  const moves = activities.filter((a) => a.security && a.quantity && ["BUY", "SELL", "SPLIT", "TRANSFER_IN", "TRANSFER_OUT"].includes(a.type))
    .sort((a, b) => a.date.localeCompare(b.date) || Number(b.type === "SPLIT") - Number(a.type === "SPLIT") || a.sources[0]!.sequence - b.sources[0]!.sequence);
  const dayKey = (a: NormalizedActivity) => `${a.date}|${positionKey(a.accountId, a.security!.symbol)}`;
  const days = new Map<string, NormalizedActivity[]>();
  for (const a of moves) days.set(dayKey(a), [...(days.get(dayKey(a)) ?? []), a]);
  const departures = new Map(moves.filter((a) => a.type === "TRANSFER_OUT" && a.transferGroup).map((a) => [a.transferGroup!, a]));
  const ordered = new Set<NormalizedActivity>();
  const started = new Set<NormalizedActivity>();
  const add = (a: NormalizedActivity) => {
    if (started.has(a)) return;
    started.add(a);
    const departure = a.type === "TRANSFER_IN" && a.transferGroup ? departures.get(a.transferGroup) : undefined;
    const before = departure ? days.get(dayKey(departure))! : [];
    before.slice(0, before.indexOf(departure!) + 1).forEach(add);
    ordered.add(a);
  };
  moves.forEach(add);
  return [...ordered];
}

/** What all units of a transfer had cost. Null when that is not known. */
export type CostOf = (transferId: string) => Decimal | null;
export const costOfUnits = (units: Decimal.Value, price: Decimal.Value | null | undefined): Decimal | null =>
  !price || new Decimal(price).isZero() ? null : new Decimal(price).times(units).toDecimalPlaces(2);

/** What these costs give for the units that NDEX prints a cost for. Null when one of them is not known. */
export function rebuiltCost({ position, units }: Figure, costOf: CostOf): Decimal | null {
  let cost = position.bought;
  for (const [id, part] of position.parts) {
    const own = costOf(id);
    if (!own) return null;
    cost = cost.plus(own.times(part));
  }
  return cost.times(units).div(position.units);
}

/** NDEX rounds an average cost to four decimals, and each amount to the cent. */
export const costTolerance = (units: Decimal): Decimal => units.times("0.00005").plus("0.01");

const isContradicted = (figure: Figure, costOf: CostOf, error = ZERO): boolean =>
  rebuiltCost(figure, costOf)?.minus(figure.bookValue).abs().gt(costTolerance(figure.units).plus(error)) ?? false;

export interface FoundCost { price: string; source: CostSource }

/** Enough to reproduce the total to the cent. */
const PRICE_DECIMALS = 10;
/** A cost is only taken from a figure whose rounding hardly matters for it. */
const PRECISION = "0.001";

/**
 * Works out the cost of transfers that arrived without one. Only a figure with a
 * single transfer in it counts: NDEX can correct the cost of one transfer in one
 * report and not in another, and the difference would end up in the next one.
 * Leaves out those that NDEX's figures do not settle or do not agree on, and those
 * whose cost was settled before, as long as the figures agree with that.
 */
export function findCosts(
  { activities, corrected }: Pick<NormalizationResult, "activities" | "corrected">, { figures, differing }: Trace, settled: ReadonlyMap<string, FoundCost> = new Map(),
): Map<string, FoundCost> {
  const found = new Map<string, FoundCost>();
  const costs = new Map(activities.map((a) => [a.id, costOfUnits(a.quantity ?? 0, a.unitPrice ?? settled.get(a.id)?.price)]));
  const costOf: CostOf = (id) => costs.get(id) ?? null;
  /** The rounding that a cost may carry. */
  const allowed = (a: NormalizedActivity, cost: Decimal) => Decimal.max(costTolerance(new Decimal(a.quantity!)), cost.times(PRECISION));
  // One that was settled before can be as far off as was allowed then.
  const errors = new Map(activities.filter((a) => !a.unitPrice && settled.has(a.id)).map((a) => [a.id, allowed(a, costOf(a.id)!)]));
  for (const a of activities) {
    if (!a.flags.includes("MISSING_COST") || !a.security) continue;
    // Then NDEX's averages cover something that the activities do not show. It can correct a cost long after the units arrived, or when they change accounts.
    if (differing.has(a.security.symbol) || corrected.has(a.security.symbol)) continue;
    const telling = figures.filter(({ position: { parts } }) => parts.size === 1 && parts.has(a.id));
    if (!telling.length || (costOf(a.id) && !telling.some((f) => isContradicted(f, costOf)))) continue;
    const { source, total, error } = telling.map(({ source, position, units, bookValue }) => {
      const [ratio, part] = [position.units.div(units), position.parts.get(a.id)!];
      return { source, total: bookValue.times(ratio).minus(position.bought).div(part), error: ratio.times(costTolerance(units)).div(part) };
    }).reduce((x, y) => (y.error.lt(x.error) ? y : x));
    const cost = total.toDecimalPlaces(2);
    if (cost.lte(0) || error.gt(allowed(a, cost))) continue;
    costs.set(a.id, cost);
    errors.set(a.id, error);
    found.set(a.id, { price: cost.div(a.quantity!).toDecimalPlaces(PRICE_DECIMALS).toFixed(), source });
  }
  const errorOf = ({ position, units }: Figure) => [...position.parts]
    .reduce((s, [id, part]) => s.plus(part.times(errors.get(id) ?? 0)), ZERO).times(units).div(position.units);
  const contradicted = figures.filter((f) => isContradicted(f, costOf, errorOf(f)));
  for (const f of contradicted) for (const id of f.position.parts.keys()) found.delete(id);
  return found;
}
