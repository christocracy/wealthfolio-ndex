import Decimal from "decimal.js";
import { rateOn, splitFactor, type PriceBook, type RateBook, type Split } from "./prices";

/** A purchase or sale from the reports. Its price includes any commission. */
export interface Trade {
  security: string;
  date: string;
  units: string;
  unitPrice: string;
  currency: string;
  /** NDEX's own rate, when the trade was converted to the account's currency. */
  printedRate: string | null;
}

export interface PriceCheck {
  security: string;
  trades: number;
  /** Trades on days with a price to compare. */
  compared: number;
  /** How far trades fall outside the day's range, as a share of the money traded. */
  outsidePct: string | null;
  /** Median of trade price over downloaded close. A split the reports do not show sits near its ratio. */
  typicalRatio: string | null;
  status: "agrees" | "disagrees" | "no-price";
}

/**
 * Commissions push trades slightly outside the range. In the reports this was
 * built on they reach 0.4% of the money traded, while the one wrong price
 * history is off by 5.6%.
 */
export const MAX_OUTSIDE_PCT = 1;

/** NDEX prints "CONV TO CAD @40.00 %US PR" for a rate of 1.4000. */
export function printedRate(description: string): string | null {
  const premium = /CONV(?:ERT)? TO CAD\s*@ ?([\d.]+) ?%/.exec(description)?.[1];
  return premium ? new Decimal(premium).div(100).plus(1).toFixed() : null;
}

/** Real trades are independent evidence that a downloaded price history is the right one. */
export function checkPrices(trades: Trade[], prices: PriceBook, rates: RateBook, splits: Split[]): PriceCheck[] {
  const bySecurity = new Map<string, Trade[]>();
  for (const t of trades) bySecurity.set(t.security, [...(bySecurity.get(t.security) ?? []), t]);

  return [...bySecurity].sort(([a], [b]) => a.localeCompare(b)).map(([security, all]) => {
    const days = prices.get(security) ?? [];
    let traded = new Decimal(0);
    let outside = new Decimal(0);
    const ratios: Decimal[] = [];
    for (const t of all) {
      const day = days.find((d) => d.date === t.date);
      if (!day) continue;
      const rate = t.currency === day.currency ? new Decimal(1)
        : t.printedRate ? new Decimal(t.printedRate)
          : rateOn(rates, day.currency, t.date)?.div(rateOn(rates, t.currency, t.date) ?? NaN);
      if (!rate || rate.isNaN()) continue;
      const scale = splitFactor(days, splits, security, t.date).times(rate);
      const price = new Decimal(t.unitPrice);
      const [low, high] = [day.low.times(scale), day.high.times(scale)];
      const gap = Decimal.max(low.minus(price), price.minus(high), 0);
      traded = traded.plus(price.times(t.units));
      outside = outside.plus(gap.times(t.units));
      ratios.push(price.div(day.close.times(scale)));
    }
    if (!ratios.length || traded.isZero())
      return { security, trades: all.length, compared: 0, outsidePct: null, typicalRatio: null, status: "no-price" as const };
    const share = outside.div(traded).times(100);
    ratios.sort((a, b) => a.cmp(b));
    return {
      security, trades: all.length, compared: ratios.length, outsidePct: share.toFixed(2),
      typicalRatio: ratios[Math.floor(ratios.length / 2)]!.toFixed(3),
      status: share.gt(MAX_OUTSIDE_PCT) ? "disagrees" as const : "agrees" as const,
    };
  });
}
