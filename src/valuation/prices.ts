import Decimal from "decimal.js";

/** One trading day of one security, as Wealthfolio downloaded it. */
export interface DayPrice {
  date: string;
  low: Decimal;
  high: Decimal;
  close: Decimal;
  currency: string;
}

export interface Split {
  /** Security key, such as "XLB@US". */
  security: string;
  date: string;
  /** New units per old unit. Below 1 for a consolidation. */
  ratio: string;
}

/** A split as one account has it. */
export interface BookedSplit extends Split {
  /** The units it brought, which NDEX rounds to whole ones. Null for a ratio that you entered. */
  added: string | null;
}

/** One split for each security and day, although every account that holds the security has a row for it. */
export function distinctSplits(booked: BookedSplit[]): Split[] {
  const groups = new Map<string, BookedSplit[]>();
  for (const s of booked) groups.set(`${s.security}|${s.date}`, [...(groups.get(`${s.security}|${s.date}`) ?? []), s]);
  return [...groups.values()].map((rows) => ({
    security: rows[0]!.security, date: rows[0]!.date, ratio: rows.find((r) => r.added === null)?.ratio ?? announcedRatio(rows),
  }));
}

/** With few units, several ratios explain them, so the usual ones come first. */
const OLD_UNITS = [2, 3, 4, 5, 10, 20, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19, 25, 30, 40, 50, 100];

/**
 * NDEX prints the units each account got, not the ratio. In a 3-for-2 split, 25 units become 37 and some cash,
 * which looks like 1.48. This finds the simplest ratio that explains the units of every account.
 */
function announcedRatio(rows: BookedSplit[]): string {
  const held = rows.filter((r) => !new Decimal(r.added!).isZero()).map((r) => {
    const before = new Decimal(r.added!).div(new Decimal(r.ratio).minus(1));
    return { before, after: before.plus(r.added!) };
  }).sort((a, b) => b.before.cmp(a.before));
  if (!held.length) return "1";
  const largest = held[0]!.after.div(held[0]!.before);
  const explains = (ratio: Decimal, slack: Decimal.Value) => held.every((h) => h.before.times(ratio).minus(h.after).abs().lt(slack));
  // 2 for 1, 1 for 2, or 5 for 4, without a rounded unit in any account.
  const exact = [largest.round(), new Decimal(1).div(new Decimal(1).div(largest).round()), new Decimal("1.25")].find((ratio) => explains(ratio, "0.001"));
  const rounded = () => OLD_UNITS.map((old) => largest.times(old).round().div(old)).find((ratio) => !ratio.isZero() && explains(ratio, 1));
  return (exact ?? rounded() ?? largest).toFixed();
}

/** Security key -> days, oldest first. */
export type PriceBook = Map<string, DayPrice[]>;

/** An older price says nothing about the day, so it is treated as missing. */
export const MAX_PRICE_AGE_DAYS = 7;

export const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/** The latest entry on or before a date, if it is recent enough to stand for that date. */
export function latest<T extends { date: string }>(days: T[] | undefined, date: string): T | null {
  let found: T | null = null;
  for (const d of days ?? []) {
    if (d.date > date) break;
    found = d;
  }
  return found && daysBetween(found.date, date) <= MAX_PRICE_AGE_DAYS ? found : null;
}

/**
 * Providers rewrite prices from before a split, so that they compare with
 * today's units. Whether that happened shows in the prices themselves: they run
 * on smoothly across the split instead of jumping. Wealthfolio uses this test too.
 */
function alreadyAdjusted(days: DayPrice[], split: Split): boolean {
  const next = days.find((d) => d.date >= split.date);
  const previous = days.filter((d) => d.date < split.date).pop();
  const ratio = new Decimal(split.ratio);
  if (!next || !previous || next.close.lte(0) || ratio.lte(0)) return false;
  const jump = previous.close.div(next.close);
  const distance = (target: Decimal) => jump.minus(target).abs().div(Decimal.max(target, 1));
  return distance(new Decimal(1)).lt(distance(ratio));
}

/** Undoes later splits: a downloaded price times this factor is what one unit cost on that date. */
export function splitFactor(days: DayPrice[] | undefined, splits: Split[], security: string, date: string): Decimal {
  return splits
    .filter((s) => s.security === security && s.date > date && alreadyAdjusted(days ?? [], s))
    .reduce((f, s) => f.times(s.ratio), new Decimal(1));
}

export interface Rate { date: string; rate: string }

/** Exchange rates into the reporting currency, and where they came from. */
export interface RateBook {
  base: string;
  source: string;
  /** Currency -> rates, oldest first. */
  rates: Map<string, Rate[]>;
}

export function rateOn(book: RateBook, currency: string, date: string): Decimal | null {
  if (currency === book.base) return new Decimal(1);
  const hit = latest(book.rates.get(currency), date);
  return hit && new Decimal(hit.rate);
}
