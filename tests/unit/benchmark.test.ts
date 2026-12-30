import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, benchmarks, readHoldings, settingsProblem, simulate, type Benchmark } from "../../src/performance/benchmark";
import { pricesUrl, readAssetHistory, type AssetHistory } from "../../src/performance/total-return";
import { yahooChart } from "../support/fake-host";

const D = (n: Decimal.Value) => new Decimal(n);
const asset = (ticker: string, days: [string, number, number?][], currency = "CAD"): [string, AssetHistory] =>
  [ticker, { ticker, name: null, currency, days: days.map(([date, close, dividend = 0]) => ({ date, close: D(close), dividend: D(dividend) })) }];
const rates = { base: "CAD", source: "test", rates: new Map([["USD", [{ date: "2030-01-01", rate: "1.4" }, { date: "2030-01-03", rate: "1.5" }]]]) };
const one: Benchmark = { id: "a", name: "A", weights: [{ ticker: "A", pct: "100" }] };
const two: Benchmark = { id: "ab", name: "AB", weights: [{ ticker: "A", pct: "60" }, { ticker: "B", pct: "40" }] };
const flows = (...list: [string, number][]) => list.map(([date, f]) => ({ date, flow: D(f) }));
const values = (days: { value: Decimal }[]) => days.map((d) => d.value.toFixed(2));

describe("benchmark simulation", () => {
  it("buys and sells at the day's close, never at an earlier or later price", () => {
    const assets = new Map([asset("A", [["2030-01-01", 10], ["2030-01-02", 20], ["2030-01-03", 40]])]);
    // 100 units; they double; 1,000 more arrives at 20, so 50 units; doubled again; 3,000 leaves.
    expect(values(simulate(one, assets, flows(["2030-01-01", 1000], ["2030-01-02", 1000], ["2030-01-03", -3000]), rates, "none")))
      .toEqual(["1000.00", "3000.00", "3000.00"]);
  });

  it("reinvests a dividend once, and pays none on money that arrives that day", () => {
    const assets = new Map([asset("A", [["2030-01-01", 10, 5], ["2030-01-02", 9, 1], ["2030-01-03", 9]])]);
    expect(values(simulate(one, assets, flows(["2030-01-01", 1000], ["2030-01-02", 900], ["2030-01-03", 0]), rates, "none")))
      .toEqual(["1000.00", "1900.00", "1900.00"]);
  });

  it("converts foreign prices at the rate of each day", () => {
    const assets = new Map([asset("A", [["2030-01-01", 10], ["2030-01-02", 10], ["2030-01-03", 10]], "USD")]);
    expect(values(simulate(one, assets, flows(["2030-01-01", 1400], ["2030-01-03", 0]), rates, "none"))).toEqual(["1400.00", "1500.00"]);
  });

  it("rebalances in the first trading day of a period, or not at all", () => {
    const assets = new Map([
      asset("A", [["2030-12-30", 10], ["2030-12-31", 20], ["2031-01-02", 20], ["2031-04-01", 40]]),
      asset("B", [["2030-12-30", 10], ["2030-12-31", 10], ["2031-01-02", 10], ["2031-04-01", 10]])]);
    const days = flows(["2030-12-30", 1000], ["2030-12-31", 0], ["2031-01-02", 0], ["2031-04-01", 0]);
    // 600 grows to 1,200 beside 400. Rebalanced to 960 and 640, then the first doubles.
    expect(values(simulate(two, assets, days, rates, "none"))).toEqual(["1000.00", "1600.00", "1600.00", "2800.00"]);
    expect(values(simulate(two, assets, days, rates, "annual"))).toEqual(["1000.00", "1600.00", "1600.00", "2560.00"]);
  });

  it("refuses to simulate what it cannot", () => {
    const short = new Map([asset("A", [["2030-01-02", 10]])]);
    expect(() => simulate(one, short, flows(["2030-01-01", 1000]), rates, "none")).toThrow(/A has no prices for the whole period/);
    const assets = new Map([asset("A", [["2030-01-01", 10], ["2030-01-02", 5]])]);
    expect(() => simulate(one, assets, flows(["2030-01-01", 1000], ["2030-01-02", -600]), rates, "none")).toThrow(/emptied this portfolio on 2030-01-02/);
  });
});

describe("benchmark settings", () => {
  it("always allocates 100%", () => {
    for (const equityPct of ["60", "72.5"])
      for (const b of benchmarks({ ...DEFAULT_SETTINGS, equityPct }))
        expect(b.weights.reduce((s, w) => s.plus(w.pct), D(0)).toFixed(), b.name).toBe("100");
    expect(benchmarks(DEFAULT_SETTINGS).find((b) => b.id === "boring")!.weights).toHaveLength(10);
  });
  it("holds the same ten in both Boring TFSA portfolios", () => {
    const tickers = (id: string) => benchmarks(DEFAULT_SETTINGS).find((b) => b.id === id)!.weights.map((w) => w.ticker);
    expect(tickers("boring-risk")).toEqual(tickers("boring"));
  });
  it("keeps the XEQT and XIC mix apart from the mix in the settings", () => {
    const mix = benchmarks({ ...DEFAULT_SETTINGS, equity: "VFV.TO", equityPct: "80" }).find((b) => b.id === "global-canada")!;
    expect(mix.weights).toEqual([{ ticker: "XEQT.TO", pct: "50" }, { ticker: "XIC.TO", pct: "50" }]);
  });
  it("reads holdings however they are typed", () => {
    expect(readHoldings("xeqt.to 60.5\n\n  GLD, 39.5%\n")).toEqual([{ ticker: "XEQT.TO", pct: "60.5" }, { ticker: "GLD", pct: "39.5" }]);
  });
  it("says what is wrong with holdings", () => {
    for (const [text, reason] of [["", /at least one/], ["GLD", /each line/], ["GLD 0", /each line/], ["GLD 50 50", /each line/], ["../x 100", /each line/], ["GLD 50\nGLD 50", /twice/], ["GLD 60\nXIC.TO 39.9", /add up to 99.9/]] as const)
      expect(() => readHoldings(text), text).toThrow(reason);
  });
  it("adds the user's own portfolios, each with a name of its own", () => {
    const own: Benchmark = { id: "mine-1", name: "Old advisor", weights: readHoldings("GLD 100") };
    const problem = (...portfolios: Benchmark[]) => settingsProblem({ ...DEFAULT_SETTINGS, portfolios });
    expect(benchmarks({ ...DEFAULT_SETTINGS, portfolios: [own] }).at(-1)).toEqual(own);
    expect(problem(own)).toBeNull();
    expect(problem({ ...own, name: " " })).toMatch(/name of up to 60/);
    expect(problem(own, { ...own, id: "mine-2", name: "old advisor " })).toMatch(/no other portfolio/);
    expect(problem({ ...own, name: "Boring TFSA" })).toMatch(/no other portfolio/);
    expect(problem({ ...own, weights: [{ ticker: "GLD", pct: "90" }] })).toMatch(/add up to 90/);
  });
  it("rejects tickers and shares that cannot be used", () => {
    expect(settingsProblem(DEFAULT_SETTINGS)).toBeNull();
    for (const bad of [{ equity: "../x" }, { equity: "" }, { bond: DEFAULT_SETTINGS.equity }, { equityPct: "0" }, { equityPct: "100" }, { equityPct: "-5" }])
      expect(settingsProblem({ ...DEFAULT_SETTINGS, ...bad }), JSON.stringify(bad)).not.toBeNull();
  });
});

describe("benchmark prices", () => {
  const days: [string, number, number?][] = [["2030-01-02", 100], ["2030-01-03", 98, 2], ["2030-01-04", 98]];
  it("asks for a ticker and two dates only", () => {
    const url = new URL(pricesUrl("XEQT.TO", "2030-01-15", "2030-02-01"));
    expect([url.pathname, [...url.searchParams.keys()]]).toEqual(["/v8/finance/chart/XEQT.TO", ["interval", "period1", "period2", "events"]]);
  });
  it("reads prices and dividends by local date", () => {
    expect(readAssetHistory("A", yahooChart(days)).days.map((d) => [d.date, d.close.toFixed(), d.dividend.toFixed()]))
      .toEqual([["2030-01-02", "100", "0"], ["2030-01-03", "98", "2"], ["2030-01-04", "98", "0"]]);
  });
  it("accepts dividends that explain the adjusted prices, and rejects ones that do not", () => {
    expect(() => readAssetHistory("A", yahooChart(days, [98, 98, 98]))).not.toThrow();
    expect(() => readAssetHistory("A", yahooChart(days, [90, 98, 98]))).toThrow(/do not agree/);
  });
  it("says when a ticker does not exist", () => {
    expect(() => readAssetHistory("NOPE", JSON.stringify({ chart: { result: null, error: { description: "No data found" } } }))).toThrow("No prices were found for NOPE: No data found");
  });
});
