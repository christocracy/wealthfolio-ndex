import Decimal from "decimal.js";
import type { PositionReport } from "../ingestion/types";
import { householdUnits, replay } from "../reconciliation/ledger";
import { CENT, positionVenue, rateToBase } from "../reconciliation/reconcile";
import { securityKey, securityLabel } from "../normalization/types";
import { latest, type PriceBook } from "./prices";
import { valueState, type ValuationInput } from "./month-end";

export interface PriceComparison {
  security: string;
  reportedPrice: string;
  marketClose: string | null;
  /** Effect on the total, in the report's currency, at NDEX's exchange rate. */
  effect: string | null;
}

/** The one date on which NDEX prints its prices and exchange rate. */
export interface PositionCheck {
  date: string;
  reported: string;
  /** Rebuilt units and cash at NDEX's own prices and rate. Tests the units alone. */
  atReportPrices: string;
  /** Securities held here that the report does not list. They are not in the rebuilt total. */
  unlisted: string[];
  /** NDEX adds up lines it rounded first, so one cent per line is allowed. */
  matches: boolean;
  prices: PriceComparison[];
  /** Total effect of price differences, null when a price is missing. */
  priceEffect: string | null;
}

export const notListed = ({ unlisted }: PositionCheck): string => (unlisted.length ? `. It does not list ${unlisted.map(securityLabel).join(", ")}` : "");

export function checkPositionReport(input: ValuationInput, report: PositionReport): PositionCheck | null {
  const date = report.header.periodEnd;
  if (!date || date > input.coveredTo) return null;
  const printed: PriceBook = new Map(report.positions.map((p) => {
    const price = new Decimal(p.price);
    return [securityKey({ symbol: p.symbol, venue: positionVenue(p.symbol, p.priceCurrency) }),
      [{ date, low: price, high: price, close: price, currency: p.priceCurrency }]];
  }));
  const rates = {
    base: report.header.currency!, source: "NDEX",
    rates: new Map(report.exchangeRates.map((r) => [r.from, [{ date, rate: r.rate }]])),
  };
  const held = replay(input.activities.filter((a) => a.date <= date));
  const own = valueState({ ...input, prices: printed, rates, splits: [] }, held, date);
  const prices = report.positions.map((p) => {
    const security = securityKey({ symbol: p.symbol, venue: positionVenue(p.symbol, p.priceCurrency) });
    const close = latest(input.prices.get(security), date)?.close;
    return {
      security, reportedPrice: p.price, marketClose: close?.toDecimalPlaces(4).toFixed() ?? null,
      effect: close?.minus(p.price).times(p.quantity).times(rateToBase(report, p.priceCurrency)).toFixed(2) ?? null,
    };
  });
  return {
    date, reported: report.total.marketValue, atReportPrices: own.close.toFixed(2),
    unlisted: [...householdUnits(held).keys()].filter((security) => !printed.has(security)).sort(),
    matches: !own.missing.length && own.close.toDecimalPlaces(2).minus(report.total.marketValue).abs().lte(CENT.times(report.positions.length + report.cash.length)),
    prices,
    priceEffect: prices.some((p) => p.effect === null) ? null
      : prices.reduce((s, p) => s.plus(p.effect!), new Decimal(0)).toFixed(2),
  };
}
