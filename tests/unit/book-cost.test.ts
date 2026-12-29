import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import type { NormalizedActivity, WealthfolioType } from "../../src/normalization/types";
import { costOfUnits, findCosts, rebuiltCost, tracePrinted, type PrintedCosts } from "../../src/reconciliation/book-cost";

let row = 0;
const activity = (type: WealthfolioType, day: string, quantity: string, over: Partial<NormalizedActivity> = {}): NormalizedActivity => {
  const id = over.id ?? `${type}-${++row}`;
  const date = `2030-01-${day}`;
  return {
    id, accountId: "D", currency: "CAD", type, date, security: { symbol: "ABC", venue: "CA" }, quantity, flow: "none", category: "", flags: [],
    sources: [{ sequence: row, settlementDate: date }] as never, ...over,
  };
};
const buy = (day: string, units: string, amount: string, over = {}) => activity("BUY", day, units, { amount, ...over });
const sell = (day: string, units: string, amount: string, over = {}) => activity("SELL", day, units, { amount, ...over });
const arrives = (day: string, units: string, over = {}) => activity("TRANSFER_IN", day, units, { flow: "external", flags: ["MISSING_COST"], ...over });
const moves = (day: string, units: string, into: object) =>
  [activity("TRANSFER_OUT", day, units, { transferGroup: "g" }), activity("TRANSFER_IN", day, units, { transferGroup: "g", accountId: "E", ...into })];
/** NDEX's line for a sale: its cost, and as the gain whatever is left of the cash. */
const line = (a: NormalizedActivity, bookValue: string, cash = a.amount!) => ({
  accountId: a.accountId, settlementDate: a.date, description: "ABC CORP", quantity: `-${a.quantity}`, bookValue, gain: (Number(cash) - Number(bookValue)).toFixed(2), currency: a.currency, page: 7, sha256: "gains",
});
const holds = (quantity: string, bookValue: string, over = {}) => ({ accountId: "D", symbol: "ABC", description: "ABC CORP", quantity, bookValue, marketValue: "0", currency: "CAD", page: 9, sha256: "gains", ...over });
type Held = NonNullable<PrintedCosts["holdings"]>;
const printed = (sales: PrintedCosts["sales"], ...holdings: Held): PrintedCosts => ({ sales, holdings: holdings.length ? holdings : null });
interface More { before?: Parameters<typeof tracePrinted>[2]; corrected?: string[]; settled?: Record<string, string> }
const find = (activities: NormalizedActivity[], costs: PrintedCosts, { before, corrected = [], settled = {} }: More = {}) => findCosts(
  { activities, corrected: new Set(corrected) }, tracePrinted(activities, costs, before), new Map(Object.entries(settled).map(([id, price]) => [id, { price, source: { report: "unrealized-gains", sha256: "earlier", page: 1 } }])));
const prices = (...args: Parameters<typeof find>) => Object.fromEntries([...find(...args)].map(([id, f]) => [id, f.price]));

describe("the cost of a transfer that arrived without one", () => {
  const transfer = arrives("02", "100", { id: "in" });

  it("is what NDEX says its units had cost when they were sold", () => {
    const sold = sell("10", "100", "1200.00");
    expect(find([transfer, sold], printed([line(sold, "1050.55")]))).toEqual(new Map([["in", { price: "10.5055", source: { report: "realized-gains", sha256: "gains", page: 7 } }]]));
  });

  it("is what is left of the average after everything that was bought before the sale", () => {
    const sold = sell("10", "60", "800.00");
    // 100 units for 1,000.00 and 20 for 260.00 make 10.50 each.
    expect(prices([transfer, buy("05", "20", "260.00"), sold], printed([line(sold, "630.00")]))).toEqual({ in: "10" });
  });

  it("does not change with a split, or with units that are sold or bought later", () => {
    const sold = sell("10", "50", "800.00");
    const later = sell("20", "10", "90.00");
    const all = [transfer, activity("SPLIT", "05", "100"), sold, buy("12", "50", "900.00"), later];
    expect(prices(all, printed([line(sold, "250.00"), line(later, "82.50")]))).toEqual({ in: "10" });
  });

  it("counts a split before everything else of its day, wherever NDEX lists it", () => {
    const sold = sell("10", "150", "1800.00");
    expect(prices([transfer, sold, activity("SPLIT", "10", "100")], printed([line(sold, "750.00")]))).toEqual({ in: "10" });
  });

  it("gives the total back to the cent, however many units there are", () => {
    const many = arrives("02", "30000", { id: "in" });
    const { in: price } = prices([many], printed([], holds("30000", "100001.00")));
    expect(costOfUnits("30000", price)!.toFixed(2)).toBe("100001.00");
  });

  it("follows the units into another account in the same currency, but not into one in another", () => {
    const [here, abroad] = [{ accountId: "E" }, { accountId: "E", currency: "USD" }].map((over) => sell("10", "100", "1200.00", over));
    expect(prices([transfer, ...moves("05", "100", {}), here!], printed([line(here!, "1000.00")]))).toEqual({ in: "10" });
    expect(prices([transfer, ...moves("05", "100", { currency: "USD" }), abroad!], printed([line(abroad!, "700.00")]))).toEqual({});
    // Nor do units that came from there have a cost that is known here.
    const other = arrives("06", "50", { id: "other", accountId: "E", currency: "USD" });
    expect(prices([transfer, ...moves("05", "100", { currency: "USD" }), other], printed([], holds("150", "2000.00", { accountId: "E", currency: "USD" })))).toEqual({});
  });

  it("comes from the figure that is rounded the least", () => {
    const sold = sell("10", "1", "12.00");
    const found = find([transfer, sold], printed([line(sold, "10.33")], holds("99", "1023.00")));
    // One unit alone would give 1,033.00.
    expect(found.get("in")).toEqual({ price: "10.3333", source: { report: "unrealized-gains", sha256: "gains", page: 9 } });
  });

  it("stays open when another transfer is in every figure that has it", () => {
    const [first, second] = [sell("10", "50", "600.00"), sell("20", "75", "900.00")];
    const other = arrives("15", "100", { id: "later" });
    expect(prices([transfer, arrives("03", "100"), first], printed([line(first, "500.00")]))).toEqual({});
    // 50 units at 10.00 and 100 at 13.00 make 12.00 each. But NDEX can count another cost for the 50 now than when it printed the first sale.
    expect(prices([transfer, first, other, second], printed([line(first, "500.00"), line(second, "900.00")]))).toEqual({ in: "10" });
    // Nor does a cost that the activity report shows tell which one the gains reports use.
    const shown = arrives("02", "100", { unitPrice: "21", flags: [] });
    expect(prices([shown, other], printed([], holds("200", "3000.00")))).toEqual({});
  });

  it("stays open when NDEX's figures contradict each other", () => {
    const [first, second] = [sell("10", "50", "600.00"), sell("20", "50", "600.00")];
    expect(prices([transfer, first, second], printed([line(first, "500.00"), line(second, "510.00")]))).toEqual({});
    expect(prices([transfer, first, second], printed([line(first, "500.00"), line(second, "500.01")]))).toEqual({ in: "10" });
    // Both are settled, and then both are in a figure that does not fit.
    const other = arrives("15", "100", { id: "later", accountId: "E" });
    const [elsewhere, together] = [sell("16", "50", "600.00", { accountId: "E" }), sell("20", "50", "600.00", { accountId: "E" })];
    const all = [transfer, first, other, elsewhere, ...moves("18", "50", {}), together];
    expect(prices(all, printed([line(first, "500.00"), line(elsewhere, "600.00"), line(together, "550.00")]))).toEqual({ in: "10", later: "12" });
    expect(prices(all, printed([line(first, "500.00"), line(elsewhere, "600.00"), line(together, "580.00")]))).toEqual({});
  });

  it("stays when a figure differs by no more than the rounding of the one it came from explains", () => {
    const [one, half] = [sell("10", "1", "20.00", { accountId: "E" }), sell("10", "25", "500.00")];
    const all = [arrives("02", "10000", { id: "in", accountId: "E" }), one, arrives("05", "50", { id: "other" }), half, ...moves("20", "25", {})];
    // One unit had cost 17.0123, and NDEX prints 17.01. The 9,999 that are left had cost 23.00 more than that gives.
    const costs = (book: string) => prices(all, printed([line(one, "17.01"), line(half, "450.00")], holds("10024", book, { accountId: "E" })));
    expect(costs("170555.99")).toEqual({ in: "17.01", other: "18" });
    expect(costs("170655.99")).toEqual({});
  });

  it("stays open when NDEX prints none, or one that the purchases alone exceed", () => {
    const whole = sell("10", "100", "1200.00");
    expect(prices([transfer, whole], printed([line(whole, "0.00")]))).toEqual({});
    expect(prices([transfer, buy("05", "100", "1000.00")], printed([], holds("200", "900.00")))).toEqual({});
  });

  it("stays open when the figure is too small to tell, but not when the cost itself is small", () => {
    const sold = sell("10", "1", "0.90");
    expect(prices([arrives("02", "10000", { id: "in" }), sold], printed([line(sold, "0.80")]))).toEqual({});
    expect(prices([arrives("02", "3", { id: "in" })], printed([], holds("3", "4.50")))).toEqual({ in: "1.5" });
  });

  it("stays open when it is a small part of a large position, because NDEX rounds the average", () => {
    const sold = (units: string) => sell("10", units, "1200000.00");
    const [all, few] = [sold("100100"), sold("1100")];
    // 1,001,012.34 for 100,100 units is 10.000123 each. NDEX counts 10.0001, which is 2.33 less in all.
    expect(prices([transfer, buy("05", "100000", "1000012.34"), all], printed([line(all, "1001010.01")]))).toEqual({});
    expect(prices([transfer, buy("05", "1000", "10012.34"), few], printed([line(few, "11012.34")]))).toEqual({ in: "10" });
  });

  it("stays open when the account held some before, or sold more than is known", () => {
    const [sold, more] = [sell("10", "100", "1200.00"), sell("10", "150", "1800.00")];
    const before = new Map([["D", new Map([["ABC@CA", new Decimal(5)], ["XYZ@CA", new Decimal(5)]])]]);
    const right = printed([line(sold, "1000.00")]);
    expect(prices([transfer, sold], right, { before })).toEqual({});
    before.get("D")!.delete("ABC@CA");
    expect(prices([transfer, sold], right, { before })).toEqual({ in: "10" });
    expect(prices([transfer, more], printed([line(more, "1500.00")]))).toEqual({});
    // From then on nothing tells what the units there had cost.
    expect(prices([buy("02", "100", "1000.00"), more, arrives("12", "100")], printed([], holds("50", "500.00")))).toEqual({});
  });

  it("stays open when NDEX lists other units than the activities add up to, in any account", () => {
    const sold = sell("10", "40", "500.00");
    const costs = (...holdings: Held) => prices([transfer, sold], printed([line(sold, "400.00")], ...holdings));
    expect(costs(holds("60", "600.00"))).toEqual({ in: "10" });
    // It knows of a purchase that the activity report does not show yet, so its average covers more.
    expect(costs(holds("70", "750.00"))).toEqual({});
    expect(costs(holds("5", "50.00", { symbol: "XYZ" }))).toEqual({});
    // An account without activities still holds what it held before.
    const before = new Map([["E", new Map([["ABC@CA", new Decimal(5)]])]]);
    const [same, other] = ["5", "6"].map((units) => printed([line(sold, "400.00")], holds("60", "600.00"), holds(units, "50.00", { accountId: "E" })));
    expect([prices([transfer, sold], same!, { before }), prices([transfer, sold], other!, { before })]).toEqual([{ in: "10" }, {}]);
    // Accounts that the activity report leaves out say nothing, and neither do other securities.
    expect(costs(holds("60", "600.00"), holds("5", "50.00", { accountId: "Z" }), holds("5", "50.00", { symbol: "XYZ" }))).toEqual({ in: "10" });
  });

  it("stays open when NDEX corrected a cost of the same security at another time", () => {
    const sold = sell("10", "100", "1200.00");
    expect(prices([transfer, sold], printed([line(sold, "1000.00")]), { corrected: ["XYZ"] })).toEqual({ in: "10" });
    expect(prices([transfer, sold], printed([line(sold, "1000.00")]), { corrected: ["ABC"] })).toEqual({});
  });

  it("is only worked out again when NDEX's figures no longer agree with it", () => {
    const [sold, small] = [sell("10", "50", "600.00"), sell("20", "3", "40.00")];
    // Within a cent of this sale, but the larger one gives it more exactly.
    const costs = printed([line(sold, "500.12"), line(small, "30.01")]);
    expect(prices([transfer, sold, small], costs)).toEqual({ in: "10.0024" });
    expect(prices([transfer, sold, small], costs, { settled: { in: "10.0023" } })).toEqual({});
    expect(prices([transfer, sold, small], costs, { settled: { in: "10.005" } })).toEqual({ in: "10.0024" });
  });

  it("allows for the rounding of one that was settled before", () => {
    const half = sell("10", "399", "16000.00");
    const all = [arrives("02", "4445", { id: "in", accountId: "E" }), arrives("05", "798", { id: "later" }), half, ...moves("15", "399", {})];
    // NDEX counts averages of 34.5242, 39.3322 and, for all together, 34.9203. The first of them gave 153,460.07 in January.
    const costs = printed([line(half, "15693.55")], holds("4844", "169153.93", { accountId: "E" }));
    expect(prices(all, costs, { settled: { in: "34.524200225" } })).toEqual({ later: "39.3322055138" });
    // With another cost than NDEX's, the figure for all does not fit.
    expect(prices(all, costs, { settled: { in: "34.6" } })).not.toHaveProperty("later");
  });

  it("is left alone when the activity report prints one, even if the gains reports use another", () => {
    const sold = sell("10", "100", "1200.00");
    expect(prices([arrives("02", "100", { id: "in", unitPrice: "12", flags: [] }), sold], printed([line(sold, "1000.00")]))).toEqual({});
  });

  it("is only taken from the sale itself: the same account, day, units, currency and cash", () => {
    const sold = sell("10", "100", "1200.00");
    const right = line(sold, "1000.00");
    for (const wrong of [{ accountId: "E" }, { settlementDate: "2030-01-11" }, { quantity: "-99" }, { currency: "USD" }, { gain: "200.01" }]) {
      const costs = printed([{ ...right, ...wrong }]);
      expect(prices([transfer, sold], costs)).toEqual({});
      expect(tracePrinted([transfer, sold], costs).unmatched).toEqual(costs.sales);
    }
    // Nothing is left of what was sold.
    expect(prices([transfer, sold], printed([], holds("100", "1000.00")))).toEqual({});
    expect(prices([transfer], printed([], holds("99", "1000.00")))).toEqual({});
    expect(prices([transfer], printed([], holds("100", "1000.00", { currency: "USD" })))).toEqual({});
  });

  it("is not taken from a sale when two securities were sold on the same terms", () => {
    const xyz = { security: { symbol: "XYZ", venue: "CA" as const } };
    const all = [transfer, arrives("02", "100", { id: "other", ...xyz }), sell("10", "100", "1200.00"), sell("10", "100", "1200.00", xyz)];
    const costs = printed([line(all[2]!, "1000.00"), line(all[3]!, "700.00")]);
    expect([prices(all, costs), tracePrinted(all, costs).unmatched]).toEqual([{}, costs.sales]);
    // A cent of difference is enough to tell them apart.
    all[3]!.amount = "1200.01";
    expect(prices(all, printed([line(all[2]!, "1000.00"), line(all[3]!, "700.00")]))).toEqual({ in: "10", other: "7" });
  });
});

describe("a cost that NDEX prints", () => {
  const rebuilt = (activities: NormalizedActivity[], costs: PrintedCosts) => {
    const units = new Map(activities.map((a) => [a.id, a]));
    return tracePrinted(activities, costs).figures.map((f) => [
      f.sold, rebuiltCost(f, (id) => costOfUnits(units.get(id)!.quantity!, units.get(id)!.unitPrice))?.toFixed(2) ?? "open", f.bookValue.toFixed(2)]);
  };

  it("is compared with the average of what the account held at that moment", () => {
    const all = [buy("02", "100", "1000.00"), sell("05", "50", "600.00"), buy("10", "50", "700.00"), sell("12", "100", "1300.00"), buy("15", "10", "90.00"), sell("20", "4", "40.00")];
    const [a, b, c] = all.filter((x) => x.type === "SELL");
    expect(rebuilt(all, printed([line(c!, "36.00"), line(b!, "1200.00"), line(a!, "500.00")], holds("6", "54.00")))).toEqual([
      ["2030-01-05", "500.00", "500.00"], ["2030-01-12", "1200.00", "1200.00"], ["2030-01-20", "36.00", "36.00"], [null, "54.00", "54.00"],
    ]);
  });

  it("counts each sale once, also when two are the same", () => {
    const [first, second] = [sell("05", "50", "600.00"), sell("05", "50", "600.00")];
    expect(rebuilt([buy("02", "100", "1000.00"), first, second], printed([line(first, "500.00")]))).toHaveLength(1);
    expect(rebuilt([buy("02", "100", "1000.00"), first, second], printed([line(first, "500.00"), line(second, "500.00")]))).toHaveLength(2);
  });

  it("includes units that came from another account that day, wherever NDEX lists that one", () => {
    // Account E comes first in the report, and D has a purchase before the units leave it.
    const [into, sold] = [activity("TRANSFER_IN", "05", "30", { transferGroup: "g", accountId: "E" }), sell("05", "30", "400.00", { accountId: "E" })];
    const rest = [buy("02", "10", "100.00"), buy("05", "20", "260.00"), activity("TRANSFER_OUT", "05", "30", { transferGroup: "g" }), buy("05", "5", "75.00")];
    expect(rebuilt([into, sold, ...rest], printed([line(sold, "360.00")], holds("5", "75.00")))).toEqual([["2030-01-05", "360.00", "360.00"], [null, "75.00", "75.00"]]);
  });

  it("is left out where units are not traced, until none of them are left, and open where a cost is not known", () => {
    const all = [activity("TRANSFER_IN", "02", "10", { transferGroup: "elsewhere" }), sell("05", "10", "100.00"), buy("08", "10", "90.00"), sell("10", "10", "100.00")];
    const [first, second] = all.filter((x) => x.type === "SELL");
    expect(rebuilt(all, printed([line(first!, "80.00"), line(second!, "90.00")]))).toEqual([["2030-01-10", "90.00", "90.00"]]);
    expect(rebuilt([arrives("02", "10"), buy("03", "10", "90.00")], printed([], holds("20", "200.00")))).toEqual([[null, "open", "200.00"]]);
  });
});
