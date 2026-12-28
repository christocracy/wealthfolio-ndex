import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { dailyHistory, type PerformanceActivity, type PerformanceInput } from "../../src/performance/daily";
import { annualize, dayReturns, link, linkBy, maxDrawdown, modifiedDietz, percent, rollingYears, volatility, xirr } from "../../src/performance/returns";

const D = (n: Decimal.Value) => new Decimal(n);
const day = (date: string, value: number, flow = 0, fees = 0) => ({ date, value: D(value), flow: D(flow), fees: D(fees) });
const returns = (...list: [string, number][]) => list.map(([date, f]) => ({ date, factor: D(f) }));

describe("time-weighted return", () => {
  it("is not affected by the size of a deposit", () => {
    // +10%, then 1,000 more arrives at the close, then -10%.
    const days = [day("2030-01-01", 1000, 1000), day("2030-01-02", 2100, 1000), day("2030-01-03", 1890)];
    expect(percent(link(dayReturns(days)))).toBe("-1.00");
  });

  it("adds fees back only when asked", () => {
    const days = [day("2030-01-01", 1000, 1000), day("2030-01-02", 990, 0, 10)];
    expect([percent(link(dayReturns(days))), percent(link(dayReturns(days, "before")))]).toEqual(["-1.00", "0.00"]);
  });

  it("groups by month, quarter and year, and gives a yearly rate only after a year", () => {
    const r = returns(["2030-03-29", 1.1], ["2030-04-01", 1.1], ["2031-01-02", 0.5]);
    expect([...linkBy(r, "quarter")].map(([k, f]) => [k, f.toFixed(2)])).toEqual([["2030 Q1", "1.10"], ["2030 Q2", "1.10"], ["2031 Q1", "0.50"]]);
    expect(annualize(D("1.21"), "2030-01-01", "2032-01-01")!.toFixed(4)).toBe("1.1000");
    expect(annualize(D("1.21"), "2030-01-01", "2030-06-01")).toBeNull();
  });

  it("rolls over full months only", () => {
    const month = (i: number, d = 28) => new Date(Date.UTC(2030, i, d)).toISOString().slice(0, 10);
    const r = Array.from({ length: 14 }, (_, i) => ({ date: month(i), factor: D(i === 0 ? 5 : 1.01) }));
    // The first month is partial, and the 14th (February 2031) is complete on the 28th.
    expect([...rollingYears(r).keys()]).toEqual(["2030-12", "2031-01", "2031-02"].slice(1));
    r[13] = { date: month(13, 10), factor: D(1.01) };
    expect([...rollingYears(r).keys()]).toEqual(["2031-01"]);
  });

  it("measures the largest fall and the volatility", () => {
    const r = returns(["2030-01-02", 1.2], ["2030-01-03", 0.75], ["2030-01-04", 1.1], ["2030-01-05", 0.9]);
    const worst = maxDrawdown("2030-01-01", r);
    expect([percent(worst.factor), worst.peak, worst.trough]).toEqual(["-25.75", "2030-01-02", "2030-01-05"]);
    const wobble = Array.from({ length: 100 }, (_, i) => ({ date: "2030-01-01", factor: D(i % 2 ? 1.01 : 0.99) }));
    expect(volatility(wobble)!.toNumber()).toBeCloseTo(0.01 * Math.sqrt(100 / 99) * Math.sqrt(252), 10);
    expect(volatility(r)).toBeNull();
  });
});

describe("money-weighted return", () => {
  it("solves a case with a known answer", () => {
    // 1,000 for a year at 10% is 1,100; 500 more then makes 1,600; another year gives 1,760.
    const flows = [{ date: "2030-01-01", amount: D(1000) }, { date: "2031-01-01", amount: D(500) }];
    expect(percent(xirr(flows, { date: "2032-01-01", amount: D(1760) })!)).toBe("10.00");
  });

  it("handles losses and withdrawals, and gives none when nothing fits", () => {
    const flows = [{ date: "2030-01-01", amount: D(1000) }, { date: "2031-01-01", amount: D(-400) }];
    expect(percent(xirr(flows, { date: "2032-01-01", amount: D(320) })!)).toBe("-20.00");
    expect(xirr([{ date: "2030-01-01", amount: D(1000) }], { date: "2030-01-01", amount: D(1000) })).toBeNull();
  });
});

describe("NDEX's monthly formula", () => {
  it("weights a flow by the share of the month after it", () => {
    // 3,000 on day 10 of 30 counts for two thirds: 120 / (10,000 + 2,000).
    expect(percent(modifiedDietz("2030-04", D(10000), D(120), [{ date: "2030-04-10", amount: D(3000) }], D(3000))!)).toBe("1.00");
  });
  it("uses the net flow when the month opens at zero", () => {
    expect(percent(modifiedDietz("2030-01", D(0), D(-20), [{ date: "2030-01-31", amount: D(10000) }], D(10000))!)).toBe("-0.20");
  });
});

describe("daily history", () => {
  const price = (date: string, close: number) => ({ date, low: D(close), high: D(close), close: D(close), currency: "USD" });
  const XYZ = { symbol: "XYZ", venue: "US" as const };
  const row = (a: Partial<PerformanceActivity>): PerformanceActivity =>
    ({ accountId: "U", type: "DEPOSIT", date: "2030-01-02", flow: "none", category: "", ...a });
  const input = (activities: PerformanceActivity[], over: Partial<PerformanceInput> = {}): PerformanceInput => ({
    activities, accountCurrency: new Map([["U", "USD"], ["C", "CAD"]]), splits: [], coveredTo: "2030-01-31",
    prices: new Map([["XYZ@US", [price("2030-01-02", 10), price("2030-01-03", 11), price("2030-01-07", 12)]]]),
    rates: { base: "CAD", source: "test", rates: new Map([["USD", [{ date: "2030-01-02", rate: "1.4" }]]]) }, ...over,
  });

  it("gives a deposit on the last weekend of a month a day of its own, unless prices are missing before it", () => {
    // 30 March 2030 is a Saturday.
    const days = (...priced: string[]) => dailyHistory(input(
      [row({ accountId: "C", date: "2030-03-27", amount: "100", flow: "external" }), row({ accountId: "C", date: "2030-03-30", amount: "5", flow: "external" })],
      { coveredTo: "2030-04-30", prices: new Map([["XYZ@US", priced.map((d) => price(d, 10))]]) },
    )).days.map((d) => `${d.date}: ${d.flow}`);
    expect(days("2030-03-27", "2030-03-28", "2030-03-29", "2030-04-01"))
      .toEqual(["2030-03-27: 100", "2030-03-28: 0", "2030-03-29: 0", "2030-03-30: 5", "2030-04-01: 0"]);
    expect(days("2030-03-27", "2030-04-01")).toEqual(["2030-03-27: 100", "2030-04-01: 5"]);
  });

  it("values transferred securities at market, and ignores moves inside the household", () => {
    const h = dailyHistory(input([
      row({ type: "TRANSFER_IN", security: XYZ, quantity: "10", flow: "external" }),
      row({ type: "TRANSFER_OUT", accountId: "U", date: "2030-01-03", security: XYZ, quantity: "4", flow: "internal" }),
      row({ type: "TRANSFER_IN", accountId: "C", date: "2030-01-03", security: XYZ, quantity: "4", flow: "internal" }),
    ]));
    expect(h.flows.map((f) => [f.amount.toFixed(2), f.kind])).toEqual([["140.00", "securities"]]);
    expect(h.days.map((d) => [d.date, d.value.toFixed(2), d.flow.toFixed(2)])).toEqual([
      ["2030-01-02", "140.00", "140.00"], ["2030-01-03", "154.00", "0.00"], ["2030-01-07", "168.00", "0.00"]]);
  });

  it("moves a weekend deposit to the next trading day, and counts fees, their tax and refunds", () => {
    const h = dailyHistory(input([
      row({ accountId: "C", amount: "1000", flow: "external" }),
      row({ accountId: "C", date: "2030-01-05", amount: "500", flow: "external" }),
      row({ accountId: "C", type: "FEE", date: "2030-01-03", amount: "20", category: "management-fee" }),
      row({ accountId: "C", type: "TAX", date: "2030-01-03", amount: "3", category: "qst-management" }),
      row({ accountId: "C", type: "CREDIT", date: "2030-01-07", amount: "5", category: "fee-refund" }),
      row({ accountId: "C", type: "FEE", date: "2030-01-07", amount: "1", category: "interest-charged" }),
    ]));
    expect(h.days.map((d) => [d.flow.toFixed(), d.fees.toFixed(), d.value.toFixed()])).toEqual([["1000", "0", "1000"], ["0", "23", "977"], ["500", "-5", "1481"]]);
    expect(h.fees.map((f) => f.kind)).toEqual(["management", "salesTax", "management"]);
  });

  it("names a security whose older price was used, unless its exchange was only closed over Christmas", () => {
    // Toronto was closed from Thursday evening to Tuesday. The other security has no price for longer.
    const other = { symbol: "ABC", venue: "US" as const };
    const days = ["2030-01-02", "2030-01-03", "2030-01-04", "2030-01-07", "2030-01-08"];
    const h = dailyHistory(input([
      row({ type: "TRANSFER_IN", security: XYZ, quantity: "10", flow: "external" }), row({ type: "TRANSFER_IN", security: other, quantity: "1", flow: "external" }),
    ], { prices: new Map([["XYZ@US", [price("2030-01-02", 10), price("2030-01-03", 11)]], ["ABC@US", days.map((d) => price(d, 1))]]), coveredTo: "2030-01-07" }));
    expect(h.gaps).toEqual([]);
    const longer = dailyHistory(input([row({ type: "TRANSFER_IN", security: XYZ, quantity: "10", flow: "external" })],
      { prices: new Map([["XYZ@US", [price("2030-01-02", 10), price("2030-01-03", 11), price("2030-01-09", 12)]], ["ABC@US", days.map((d) => price(d, 1))]]) }));
    expect(longer.gaps).toEqual([{ security: "XYZ@US", priceDate: "2030-01-03", until: "2030-01-08" }]);
  });

  it("stops rather than guess a missing price or rate", () => {
    const transfer = row({ type: "TRANSFER_IN", security: XYZ, quantity: "10", flow: "external" });
    expect(() => dailyHistory(input([transfer], { prices: new Map([["OTHER@US", [price("2030-01-02", 1)]]]) }))).toThrow(/XYZ@US was transferred .* no price/);
    expect(() => dailyHistory(input([transfer], { rates: { base: "CAD", source: "test", rates: new Map() } }))).toThrow(/exchange rate/);
  });
});
