import Decimal from "decimal.js";
import { daysBetween } from "../valuation/prices";

export const PRICE_HOST = "query1.finance.yahoo.com";
/** Yahoo refuses requests that do not say what sent them. */
export const PRICE_HEADERS = { "User-Agent": "Wealthfolio-NDEX-Importer/0.4" };

/** Daily prices and dividends of one ticker. The request holds a ticker and two dates, nothing else. */
export function pricesUrl(ticker: string, from: string, to: string): string {
  const seconds = (date: string, days: number) => Date.parse(date) / 1000 + days * 86_400;
  return `https://${PRICE_HOST}/v8/finance/chart/${encodeURIComponent(ticker)}` +
    `?interval=1d&period1=${seconds(from, -10)}&period2=${seconds(to, 1)}&events=div%2Csplits`;
}

/** One trading day. Prices and dividends are both already adjusted for splits. */
export interface AssetDay { date: string; close: Decimal; dividend: Decimal }

export interface AssetHistory {
  ticker: string;
  /** As Yahoo writes it. */
  name: string | null;
  currency: string;
  days: AssetDay[];
}

interface Chart {
  chart?: {
    error?: { description?: string } | null;
    result?: {
      meta: { currency?: string; longName?: string; shortName?: string; gmtoffset?: number };
      timestamp?: number[];
      events?: { dividends?: Record<string, { amount: number; date: number }> };
      indicators: { quote: { close?: (number | null)[] }[]; adjclose?: { adjclose?: (number | null)[] }[] };
    }[] | null;
  };
}

/** How far the total return may stray from Yahoo's own dividend-adjusted prices. */
const MAX_DRIFT = new Decimal("0.005");

export function readAssetHistory(ticker: string, body: string): AssetHistory {
  const chart = (JSON.parse(body) as Chart).chart;
  const result = chart?.result?.[0];
  if (!result?.timestamp?.length || !result.meta.currency)
    throw new Error(`No prices were found for ${ticker}${chart?.error?.description ? `: ${chart.error.description}` : ""}`);
  const localDate = (seconds: number) => new Date((seconds + (result.meta.gmtoffset ?? 0)) * 1000).toISOString().slice(0, 10);

  const dividends = new Map<string, Decimal>();
  for (const d of Object.values(result.events?.dividends ?? {})) {
    const date = localDate(d.date);
    dividends.set(date, (dividends.get(date) ?? new Decimal(0)).plus(d.amount));
  }
  const closes = result.indicators.quote[0]?.close ?? [];
  const adjusted = result.indicators.adjclose?.[0]?.adjclose ?? [];
  const days: AssetDay[] = [];
  const checks: Decimal[] = [];
  let carried = new Decimal(0);
  result.timestamp.forEach((seconds, i) => {
    const date = localDate(seconds);
    const dividend = carried.plus(dividends.get(date) ?? 0);
    const close = closes[i];
    // A dividend on a day without a price is paid out at the next one.
    if (!close || days[days.length - 1]?.date === date) { carried = dividend; return; }
    carried = new Decimal(0);
    days.push({ date, close: new Decimal(close).toDecimalPlaces(6), dividend });
    if (adjusted[i]) checks.push(new Decimal(adjusted[i]!));
  });
  if (!days.length) throw new Error(`No prices were found for ${ticker}`);
  if (checks.length === days.length) {
    const own = days.slice(1).reduce((f, d, i) => f.times(d.close.plus(d.dividend)).div(days[i]!.close), new Decimal(1));
    const theirs = checks[checks.length - 1]!.div(checks[0]!);
    if (own.div(theirs).minus(1).abs().gt(MAX_DRIFT))
      throw new Error(`The dividends and adjusted prices of ${ticker} do not agree, so its total return is not reliable`);
  }
  return { ticker, name: result.meta.longName ?? result.meta.shortName ?? null, currency: result.meta.currency, days };
}

/** Exchanges can be closed for a few days, but not for this long. */
export const coversPeriod = (asset: AssetHistory, from: string, to: string): boolean =>
  asset.days[0]!.date <= from && daysBetween(asset.days[asset.days.length - 1]!.date, to) <= 7;
