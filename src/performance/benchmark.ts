import Decimal from "decimal.js";
import { rateOn, type RateBook } from "../valuation/prices";
import type { Day } from "./daily";
import { periodOf } from "./returns";
import { coversPeriod, type AssetHistory } from "./total-return";

export type Rebalancing = "none" | "annual" | "quarterly";

export interface Benchmark {
  id: string;
  name: string;
  /** Ticker -> share of the portfolio, in percent. */
  weights: { ticker: string; pct: string }[];
}

export interface BenchmarkSettings {
  rebalancing: Rebalancing;
  equity: string;
  bond: string;
  equityPct: string;
}

export const DEFAULT_SETTINGS: BenchmarkSettings = { rebalancing: "annual", equity: "XEQT.TO", bond: "XBB.TO", equityPct: "60" };

const BORING = ["XDG.TO", "XEI.TO", "BAM.TO", "BN.TO", "CSU.TO", "DOL.TO", "ENB.TO", "FTS.TO", "CNR.TO", "TD.TO"];

/**
 * The same ten, weighted so that each adds about the same risk. Worked out once
 * from weekly prices, December 2022 to December 2026, and rounded; not updated.
 */
const BORING_RISK_BALANCED: Record<string, string> = {
  "XDG.TO": "14", "XEI.TO": "13", "BAM.TO": "6", "BN.TO": "6", "CSU.TO": "7", "DOL.TO": "10", "ENB.TO": "11", "FTS.TO": "14", "CNR.TO": "10", "TD.TO": "9",
};

export function benchmarks(s: BenchmarkSettings): Benchmark[] {
  const single = (id: string, name: string, ticker: string): Benchmark => ({ id, name, weights: [{ ticker, pct: "100" }] });
  return [
    single("sp500", "S&P 500 (VFV)", "VFV.TO"),
    single("canada", "Canadian stocks (XIC)", "XIC.TO"),
    single("global", "Global stocks (XEQT)", "XEQT.TO"),
    // XEQT is about a quarter XIC already, so this is a little over 60% Canadian.
    { id: "global-canada", name: "50/50 XEQT and XIC", weights: [{ ticker: "XEQT.TO", pct: "50" }, { ticker: "XIC.TO", pct: "50" }] },
    single("gold", "Gold (GLD)", "GLD"),
    {
      id: "balanced", name: `${s.equityPct}/${new Decimal(100).minus(s.equityPct)} stocks and bonds`,
      weights: [{ ticker: s.equity, pct: s.equityPct }, { ticker: s.bond, pct: new Decimal(100).minus(s.equityPct).toFixed() }],
    },
    { id: "boring", name: "Boring TFSA", weights: BORING.map((ticker) => ({ ticker, pct: "10" })) },
    { id: "boring-risk", name: "Boring TFSA, risk-balanced", weights: BORING.map((ticker) => ({ ticker, pct: BORING_RISK_BALANCED[ticker]! })) },
  ];
}

/** In words when the settings cannot be used, otherwise null. */
export function settingsProblem(s: BenchmarkSettings): string | null {
  if (![s.equity, s.bond].every((t) => /^[A-Z0-9][A-Z0-9.=^-]{0,14}$/.test(t))) return "Enter tickers as Yahoo Finance writes them, such as XEQT.TO";
  if (s.equity === s.bond) return "Choose two different tickers";
  if (!/^\d{1,2}(\.\d+)?$/.test(s.equityPct) || Number(s.equityPct) <= 0) return "Enter a share of stocks between 0 and 100";
  return null;
}

/**
 * Puts the household's own deposits into a benchmark, and takes its withdrawals
 * out, on the same days. A day's money trades at that day's close, and nothing
 * later than that day is ever looked at. Fractional units, no commissions, no
 * tax; dividends buy more units at the close of the day they go ex-dividend.
 */
export function simulate(
  benchmark: Benchmark, assets: Map<string, AssetHistory>, days: Pick<Day, "date" | "flow">[], rates: RateBook, rebalancing: Rebalancing,
): Day[] {
  const zero = new Decimal(0);
  const [first, last] = [days[0]!.date, days[days.length - 1]!.date];
  const held = benchmark.weights.map(({ ticker, pct }) => {
    const asset = assets.get(ticker);
    if (!asset) throw new Error(`No prices were found for ${ticker}`);
    if (!coversPeriod(asset, first, last)) throw new Error(`${ticker} has no prices for the whole period`);
    return { asset, weight: new Decimal(pct).div(100), units: zero, next: 0, price: zero };
  });
  let previous = first;
  return days.map(({ date, flow }) => {
    for (const h of held) {
      for (; h.next < h.asset.days.length && h.asset.days[h.next]!.date <= date; h.next++) {
        const day = h.asset.days[h.next]!;
        h.units = h.units.times(day.dividend.div(day.close).plus(1));
        h.price = day.close;
      }
    }
    const worth = held.map((h) => {
      const rate = rateOn(rates, h.asset.currency, date);
      if (!rate) throw new Error(`No ${h.asset.currency} exchange rate for ${date}`);
      return h.price.times(rate);
    });
    const before = held.reduce((s, h, i) => s.plus(h.units.times(worth[i]!)), zero);
    const value = before.plus(flow);
    if (value.lt(0)) throw new Error(`Your withdrawals would have emptied this portfolio on ${date}`);

    const by = rebalancing === "annual" ? "year" : "quarter";
    const due = rebalancing !== "none" && periodOf(date, by) !== periodOf(previous, by);
    held.forEach((h, i) => {
      if (due || before.isZero()) h.units = value.times(h.weight).div(worth[i]!);
      // Money comes in at the target shares, and out of everything alike.
      else if (flow.gt(0)) h.units = h.units.plus(flow.times(h.weight).div(worth[i]!));
      else h.units = h.units.times(value).div(before);
    });
    previous = date;
    return { date, value, flow, fees: zero };
  });
}
