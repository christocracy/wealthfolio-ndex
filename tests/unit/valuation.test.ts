import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { canadianExchange } from "../../src/normalization/securities";
import type { LedgerActivity } from "../../src/reconciliation/ledger";
import { readRates, ratesUrl } from "../../src/valuation/bank-of-canada";
import { compareMonthEnds, type ValuationInput } from "../../src/valuation/month-end";
import { checkPrices, printedRate, type Trade } from "../../src/valuation/price-check";
import { checkPositionReport } from "../../src/valuation/position-check";
import { distinctSplits, latest, rateOn, splitFactor, type DayPrice, type RateBook } from "../../src/valuation/prices";

const day = (date: string, close: number, low = close, high = close, currency = "USD"): DayPrice =>
  ({ date, low: new Decimal(low), high: new Decimal(high), close: new Decimal(close), currency });
const rates: RateBook = { base: "CAD", source: "test", rates: new Map([["USD", [{ date: "2030-01-31", rate: "1.4" }]]]) };
const ABC = { symbol: "ABC", venue: "US" as const };

/** 1,000 USD in; 10 units bought for 500; later doubled by a split. */
const activities: LedgerActivity[] = [
  { accountId: "U", type: "DEPOSIT", date: "2030-01-02", amount: "1000" },
  { accountId: "U", type: "BUY", date: "2030-01-10", security: ABC, quantity: "10", amount: "500" },
  { accountId: "U", type: "SPLIT", date: "2030-02-10", security: ABC, amount: "2" },
];
const split = { security: "ABC@US", date: "2030-02-10", ratio: "2" };
const input = (prices: DayPrice[], over: Partial<ValuationInput> = {}): ValuationInput => ({
  activities, accountCurrency: new Map([["U", "USD"]]), prices: new Map([["ABC@US", prices]]), rates, splits: [split], coveredTo: "2030-02-28", ...over,
});
const january = (endingValue: string) => [{ period: "2030-01", endingValue }];

describe("month-end values", () => {
  // 500 USD cash + 10 units x 60 USD = 1,100 USD = 1,540 CAD.
  it("values pre-split units at a price the provider halved afterwards", () => {
    const [m] = compareMonthEnds(input([day("2030-01-31", 30, 29, 31), day("2030-02-08", 30), day("2030-02-11", 30)]), january("1540"));
    expect(m).toMatchObject({ date: "2030-01-31", rebuilt: "1540.00", difference: "0.00", status: "within", low: "1512.00", high: "1568.00" });
    expect(m!.holdings).toEqual([expect.objectContaining({ units: "10", price: "60", value: "840.00" })]);
  });

  it("gives the same value when the provider did not rewrite its prices", () => {
    const [m] = compareMonthEnds(input([day("2030-01-31", 60), day("2030-02-08", 60), day("2030-02-11", 30)]), january("1540"));
    expect(m!.rebuilt).toBe("1540.00");
  });

  it("says so when NDEX's value is outside the day's prices, and does not adjust either figure", () => {
    const prices = [day("2030-01-31", 30, 29, 31), day("2030-02-08", 30), day("2030-02-11", 30)];
    const [below, edge] = [january("1500"), january("1512")].map((r) => compareMonthEnds(input(prices), r)[0]!);
    expect(below).toMatchObject({ status: "outside", reported: "1500", rebuilt: "1540.00", difference: "40.00", differencePct: "2.667" });
    expect(edge).toMatchObject({ status: "within" });
  });

  it("uses the last trading day when the month ends on a weekend", () => {
    // 31 March 2030 is a Sunday.
    const friday = { ...rates, rates: new Map([["USD", [{ date: "2030-03-29", rate: "1.5" }, { date: "2030-04-01", rate: "9" }]]]) };
    const prices = [day("2030-02-08", 30), day("2030-02-11", 30), day("2030-03-29", 30), day("2030-04-01", 99)];
    const [m] = compareMonthEnds(input(prices, { rates: friday, coveredTo: "2030-04-30" }), [{ period: "2030-03", endingValue: "1650" }]);
    expect(m).toMatchObject({ date: "2030-03-29", rebuilt: "1650.00" }); // (500 + 20 x 30) x 1.5
  });

  it("shows no total when a price, a rate or transactions are missing", () => {
    const prices = [day("2030-01-31", 30)];
    const held = input(prices, { activities: [...activities, { accountId: "U", type: "TRANSFER_IN", date: "2030-01-03", security: { symbol: "XYZ", venue: "CA" }, quantity: "7" }] });
    expect(compareMonthEnds(held, january("1540"))[0]).toMatchObject({ status: "incomplete", rebuilt: null, missing: ["price of 7 units of XYZ (Canada)"] });
    const noRate = input(prices, { rates: { ...rates, rates: new Map() } });
    expect(compareMonthEnds(noRate, january("1540"))[0]).toMatchObject({ rebuilt: null, missing: ["USD exchange rate"] });
    expect(compareMonthEnds(input(prices, { coveredTo: "2030-01-15" }), january("1540"))[0]).toMatchObject({ rebuilt: null, missing: ["transactions after 2030-01-15"] });
    expect(compareMonthEnds(input([]), january("1540"))[0]).toMatchObject({ rebuilt: null, status: "incomplete" });
  });
});

describe("a position report", () => {
  // 500 USD cash + 10 units x 60 USD at 1.3978. NDEX rounds each printed line, then adds them up.
  const report = (total: string) => ({
    kind: "position", header: { periodEnd: "2030-01-31", currency: "CAD" }, exchangeRates: [{ from: "USD", to: "CAD", rate: "1.3978" }],
    positions: [{ symbol: "ABC", quantity: "10", price: "60", priceCurrency: "USD" }], cash: [{}], total: { marketValue: total },
  }) as unknown as Parameters<typeof checkPositionReport>[1];
  it("proves the units when the total differs by no more than a cent for each printed line", () => {
    const check = (total: string) => checkPositionReport(input([day("2030-01-31", 60)]), report(total));
    expect(check("1537.58")).toMatchObject({ atReportPrices: "1537.58", matches: true });
    expect(check("1537.60")!.matches).toBe(true);
    expect(check("1537.61")!.matches).toBe(false);
  });
  it("does not match while units are held that it does not list", () => {
    const more = [...activities, { accountId: "U", type: "TRANSFER_IN" as const, date: "2030-01-03", security: { symbol: "XYZ", venue: "CA" as const }, quantity: "7" }];
    expect(checkPositionReport(input([day("2030-01-31", 60)], { activities: more }), report("1537.58"))).toMatchObject({ atReportPrices: "1537.58", matches: false, unlisted: ["XYZ@CA"] });
  });
});

describe("a split", () => {
  /** Units before and after, for each account. NDEX prints only what was added. */
  const ratio = (...accounts: [before: number, after: number][]) => distinctSplits(accounts.map(([before, after]) =>
    ({ security: "ABC@US", date: "2030-02-10", ratio: new Decimal(after).div(before).toDecimalPlaces(10).toFixed(), added: String(after - before) }))).map((s) => Number(Number(s.ratio).toFixed(4)));
  it("counts once, however many accounts hold the security", () => {
    expect(ratio([10, 20], [7, 14])).toEqual([2]);
    expect(ratio([50, 5], [2000, 200])).toEqual([0.1]);
    expect(ratio([100, 105])).toEqual([1.05]);
  });
  it("has the ratio that was announced, although each account got whole units", () => {
    expect([ratio([100, 150], [25, 37]), ratio([25, 37]), ratio([3, 4], [31, 46])]).toEqual([[1.5], [1.5], [1.5]]);
    expect([ratio([35, 3]), ratio([16, 2]), ratio([1234, 154], [9, 1])]).toEqual([[0.1], [0.125], [0.125]]);
    // 5 for 4 leaves nothing over. 4 for 3 would, and is only tried after it.
    expect([ratio([8, 10], [4, 5]), ratio([12, 16])]).toEqual([[1.25], [1.3333]]);
    // Nothing simple explains it. Then the account with the most units says most about it.
    expect([ratio([1000, 1037]), ratio([3, 4], [1000, 1037])]).toEqual([[1.037], [1.037]]);
    expect(ratio([1, 1])).toEqual([1]);
  });
  it("keeps the ratio that you entered, and those of other days", () => {
    const own = { security: "ABC@US", date: "2030-02-10", ratio: "1.4", added: null };
    expect(distinctSplits([{ ...own, ratio: "1.48", added: "12" }, own, { ...own, date: "2030-02-20", ratio: "3" }]))
      .toEqual([{ security: "ABC@US", date: "2030-02-10", ratio: "1.4" }, { security: "ABC@US", date: "2030-02-20", ratio: "3" }]);
  });
});

describe("prices and rates", () => {
  it("never looks ahead, and never uses an old price", () => {
    const days = [day("2030-01-10", 1), day("2030-01-20", 2)];
    expect(latest(days, "2030-01-09")).toBeNull();
    expect(latest(days, "2030-01-17")!.date).toBe("2030-01-10");
    expect(latest(days, "2030-01-18")).toBeNull();
    expect(rateOn(rates, "CAD", "1999-01-01")!.toFixed()).toBe("1");
    expect(rateOn(rates, "EUR", "2030-01-31")).toBeNull();
  });

  it("applies a split only to earlier dates of the same security", () => {
    const days = [day("2030-02-08", 30), day("2030-02-11", 30)];
    expect(splitFactor(days, [split], "ABC@US", "2030-02-09").toFixed()).toBe("2");
    expect(splitFactor(days, [split], "ABC@US", "2030-02-10").toFixed()).toBe("1");
    expect(splitFactor(days, [split], "ABC@CA", "2030-02-09").toFixed()).toBe("1");
  });

  it("reads the Bank of Canada's format and sends only dates", () => {
    expect(ratesUrl("2029-12-15", "2030-02-28")).toBe("https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?start_date=2029-12-15&end_date=2030-02-28");
    expect(readRates('{"observations":[{"d":"2030-01-03","FXUSDCAD":{"v":"1.41"}},{"d":"2030-01-02","FXUSDCAD":{"v":"1.4"}},{"d":"2030-01-04"}]}'))
      .toEqual([{ date: "2030-01-02", rate: "1.4" }, { date: "2030-01-03", rate: "1.41" }]);
    expect(() => readRates('{"observations":[]}')).toThrow(/no exchange rates/);
  });

  it("knows which funds trade on Cboe Canada", () => {
    expect([canadianExchange("HISA"), canadianExchange("XIC")]).toEqual(["NEOE", "XTSE"]);
  });
});

describe("checking prices against real trades", () => {
  const trade = (over: Partial<Trade> = {}): Trade =>
    ({ security: "ABC@US", date: "2030-01-31", units: "100", unitPrice: "50", currency: "USD", printedRate: null, ...over });
  const check = (trades: Trade[], days: DayPrice[], splits = [] as typeof split[]) => checkPrices(trades, new Map([["ABC@US", days]]), rates, splits)[0]!;

  it("accepts a commission and rejects a rescaled history", () => {
    expect(check([trade({ unitPrice: "50.15" })], [day("2030-01-31", 50)])).toMatchObject({ status: "agrees", outsidePct: "0.30" });
    expect(check([trade()], [day("2030-01-31", 53)])).toMatchObject({ status: "disagrees", typicalRatio: "0.943" });
  });

  it("agrees again once the split is recorded", () => {
    const days = [day("2030-01-31", 25), day("2030-02-08", 25), day("2030-02-11", 25)];
    expect(check([trade()], days).status).toBe("disagrees");
    expect(check([trade()], days, [split]).status).toBe("agrees");
  });

  it("converts with NDEX's printed rate, or the published one", () => {
    expect(printedRate("ABC FUND - @X1 CONV TO CAD @44.50 %US PR UNSOLICITED")).toBe("1.445");
    expect(printedRate("ABC FUND - @X1 UNSOLICITED")).toBeNull();
    const days = [day("2030-01-31", 50)];
    expect(check([trade({ currency: "CAD", unitPrice: "72.25", printedRate: "1.445" })], days)).toMatchObject({ status: "agrees", outsidePct: "0.00" });
    expect(check([trade({ currency: "CAD", unitPrice: "70" })], days)).toMatchObject({ status: "agrees", outsidePct: "0.00" });
  });

  it("reports a security with no prices", () => {
    expect(check([trade()], [])).toMatchObject({ status: "no-price", compared: 0, outsidePct: null });
  });
});
