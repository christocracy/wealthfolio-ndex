/**
 * One account in CAD that holds Canadian and US securities, and has no account in US dollars beside it. NDEX converts every
 * trade and distribution by itself and prints its rate for each trade, so nothing in US dollars ever reaches the cash.
 */
import Decimal from "decimal.js";
import { beforeEach, describe, expect, it } from "vitest";
import { parseDocument } from "../../src/ingestion/parse-document";
import type { ParsedDocument } from "../../src/ingestion/types";
import { commitImport, planImport, type ImportPlan } from "../../src/persistence/import-service";
import { replay } from "../../src/reconciliation/ledger";
import { compareMonthEnds, valueOn, type ValuationInput } from "../../src/valuation/month-end";
import { printedRate } from "../../src/valuation/price-check";
import { FakeHost } from "../support/fake-host";
import { activityPdf, positionPdf, realizedPdf, unrealizedPdf, type GainsAccount, type HoldingLine, type PositionLine, type Row } from "../support/ndex-pdf";
import { account, activity } from "../support/scenario";

const P = "9ZZ1P";
const XLB = "MATERIALS SEL SEC SPDR", ZCS = "BMO SHORT CORP BD INDX ETF";
/** 30 US units for 2,810.00 CAD, at two rates of NDEX. 12 of them are sold at a third. */
const january: Row[] = [
  ["2030/01/07", "2030/01/07", "", "CONTRIBUTION", "CONT", "", "10,000.00"],
  ["2030/01/08", "2030/01/09", "XLB", `${XLB} - @DDD111\nCONV TO CAD @40.00 %US PR UNSOLICITED`, "BUY", "10", "-910.00"],
  ["2030/01/08", "2030/01/09", "ZCS", `${ZCS} - @DDD112 UNSOLICITED`, "BUY", "100", "-1,400.00"],
  ["2030/01/14", "2030/01/15", "XLB", `${XLB} - INTERNAL/INTERNE#:X1\nCONV TO CAD @42.50 % US PR`, "BUY", "20", "-1,900.00"],
  ["2030/01/15", "2030/01/15", "XLB", `${XLB} FOR INCOME (NRT DEDUCTED)`, "DIVFI", "", "20.00"],
  ["2030/01/15", "2030/01/15", "XLB", `${XLB} FED TAX WITHHELD`, "DIVWT", "", "-3.00"],
  ["2030/01/18", "2030/01/18", "ZCS", ZCS, "TXPDDV", "", "5.00"],
  ["2030/01/22", "2030/01/23", "XLB", `${XLB} - @DDD113\nCONV TO CAD @38.00 %US PR UNSOLICITED`, "SELL", "-12", "1,180.00"],
];
const february: Row[] = [
  ["2030/02/05", "2030/02/05", "ZCS", ZCS, "TXPDDV", "", "6.00"],
  ["2030/02/05", "2030/02/05", "ZCS", ZCS, "STKDIV", "", "-6.00"],
  ["2030/02/14", "2030/02/14", "XLB", `${XLB} FOR INCOME (NRT DEDUCTED)\nCONVERT TO CAD @ 1.39000`, "DIVFI", "", "10.00"],
  ["2030/02/14", "2030/02/14", "XLB", `${XLB} FED TAX WITHHELD\nCONVERT TO CAD @ 1.39000`, "DIVWT", "", "-1.50"],
];
/** Contribution, less the three purchases, plus net income and the sale. */
const CASH = { january: "6992.00", february: "7000.50" };
/** 2,810.00 for 30 units, of which 18 are left. */
const BOOK = "1686.00";

let host: FakeHost;
beforeEach(() => { host = new FakeHost(); });
const read = async (pdf: Promise<Uint8Array>) => parseDocument("a.pdf", await pdf);
const resp = (rows: Row[]) => account(P, "RESP-P", "CAD", rows);
const report = (rows = [...january, ...february], over = {}) => read(activityPdf(activity({ accounts: [resp(rows)], ...over })));
const firstMonth = () => report(january, { end: "January 31, 2030", closingDate: "2030/01/31" });
const group = (plan: ImportPlan, id: string) => plan.reconciliation!.groups.find((g) => g.id === id)!;

/** At NDEX's 1.44 on the last day, 18 units at US$70.00 are worth 1,814.40. */
const line = (kind: PositionLine["kind"], description: string, book: string, market: string, gain: string, rest: Partial<PositionLine> = {}): PositionLine =>
  ({ kind, description, book, market, gain, income: "0.00", ...rest });
const position = (asAt = "February 28, 2030") => read(positionPdf(asAt, "1.4400", [
  line("class", "Cash Balance", "7,000.50", "7,000.50", "0.00"), line("cash", "Canadian Cash Balance", "7,000.50", "7,000.50", "0.00"),
  line("class", "Holdings", "3,086.00", "3,224.40", "138.40"),
  line("position", ZCS, "1,400.00", "1,410.00", "10.00", { symbol: "ZCS", quantity: "100", cost: "14.0000", price: "14.10" }),
  line("position", XLB, "1,686.00", "1,814.40", "128.40", { symbol: "XLB", quantity: "18", costCurrency: "USD", cost: "66.1000", priceCurrency: "USD", price: "70.00" }),
  line("total", "Totals (Including Cash Balance)", "10,086.50", "10,224.90", "138.40"),
]));
const realized = () => read(realizedPdf([{ id: P, label: "RESP-P", lines: [["2030/01/23", XLB, "-12", "1,189.95", "9.95", "1,124.00"]] }]));
const held = (value = "1,814.40", over: Partial<GainsAccount<HoldingLine>> = {}, asAt?: string) => read(unrealizedPdf([{
  id: P, label: "RESP-P", ...over, lines: [["ZCS", ZCS, "100", "14.0000", "1,400.00", "1,410.00"], ["XLB", XLB, "18", "93.6667", "1,686.00", value]],
}], asAt));
const all = async () => [await report(), await position(), await realized(), await held()];
const importAll = async (...documents: ParsedDocument[]) => commitImport(host, await planImport(host, documents));

describe("what is imported", () => {
  it("takes the account's currency from NDEX, never from what the account holds", async () => {
    const { batch } = await importAll(...await all());
    expect(batch.status).toBe("complete");
    expect(host.accountRows.map((a) => [a.accountNumber, a.currency])).toEqual([[P, "CAD"]]);
    expect(new Set(host.rows.filter((r) => r.assetId).map((r) => r.assetId))).toEqual(new Set(["XLB|USD", "ZCS|CAD"]));
  });

  it("books every trade, distribution and tax at the CAD that NDEX settled, so no US-dollar cash can appear", async () => {
    await importAll(...await all());
    expect(new Set(host.rows.map((r) => r.currency))).toEqual(new Set(["CAD"]));
    // Wealthfolio would convert the cash again with a rate of its own.
    expect(host.rows.filter((r) => (r as { fxRate?: unknown }).fxRate != null)).toEqual([]);
    const xlb = host.rows.filter((r) => r.assetId === "XLB|USD").map((r) => [r.date.slice(0, 10), r.activityType, r.quantity, r.amount]);
    expect(xlb).toEqual([
      ["2030-01-08", "BUY", "10", "910"], ["2030-01-14", "BUY", "20", "1900"], ["2030-01-15", "DIVIDEND", null, "17"],
      ["2030-01-22", "SELL", "12", "1180"], ["2030-02-14", "DIVIDEND", null, "8.5"],
    ]);
    // A reinvested distribution raises the cost and moves no cash.
    expect(host.rows.filter((r) => r.activityType === "ADJUSTMENT").map((r) => [r.subtype, r.amount])).toEqual([["NOTIONAL_DISTRIBUTION", "6"]]);
  });

  it("has a cash balance in CAD alone, equal to NDEX's on every day it is known", async () => {
    const { activities } = (await planImport(host, await all())).normalized!;
    const on = (day: string) => replay(activities.filter((a) => a.date <= day)).cash;
    expect([...on("2030-01-31")].map(([id, c]) => [id, c.toFixed(2)])).toEqual([[P, CASH.january]]);
    expect([...on("2030-02-28")].map(([id, c]) => [id, c.toFixed(2)])).toEqual([[P, CASH.february]]);
  });

  it("keeps NDEX's own rate of each purchase, which gives the average cost in US dollars", async () => {
    const buys = (await planImport(host, await all())).normalized!.activities.filter((a) => a.security?.symbol === "XLB" && a.type === "BUY");
    const rates = buys.map((b) => printedRate(b.sources[0]!.description));
    expect(rates).toEqual(["1.4", "1.425"]);
    const [cad, usd] = [new Decimal(2810), buys.reduce((s, b, i) => s.plus(new Decimal(b.amount!).div(rates[i]!)), new Decimal(0))];
    expect([usd.toFixed(2), cad.div(usd).toFixed(4)]).toEqual(["1983.33", "1.4168"]);
  });
});

describe("what it is compared with", () => {
  it("agrees with NDEX on cash, units, cost and value, and so on the gain in CAD", async () => {
    const plan = await planImport(host, await all());
    expect([plan.blockers, plan.reconciliation!.skipped]).toEqual([[], []]);
    expect(plan.reconciliation!.groups.flatMap((g) => g.checks.filter((c) => !c.exact).map((c) => [g.id, c.id]))).toEqual([]);
    const cost = group(plan, "book-cost").checks.find((c) => c.label.startsWith("XLB") && c.label.endsWith("still held"))!;
    const value = group(plan, "holding-values").checks.find((c) => c.label.startsWith("XLB"))!;
    expect([cost.actual, value.actual, new Decimal(value.actual).minus(cost.actual).toFixed(2)]).toEqual(["1686", "1814.4", "128.40"]);
    expect(new Decimal(cost.actual).toFixed(2)).toBe(BOOK);
  });

  it.each([["not converted", "1,260.00"], ["converted twice", "2,612.74"]])("notices a value that was %s, and does not stop the import for it", async (_, value) => {
    const plan = await planImport(host, [await report(), await position(), await realized(), await held(value)]);
    expect(group(plan, "holding-values").checks.filter((c) => !c.ok).map((c) => [c.label, c.actual])).toEqual([["XLB in RESP-P (9ZZ1P), CAD", "1814.4"]]);
    expect(plan.blockers).toEqual([]);
  });

  it("compares values only when all reports are from the same day", async () => {
    const without = await planImport(host, [await report(), await realized(), await held()]);
    expect(group(without, "holding-values")).toBeUndefined();
    expect(without.reconciliation!.skipped).toEqual(["Household units and cash: no position report was provided"]);
    const other = await planImport(host, [await report(), await position("February 27, 2030"), await realized(), await held()]);
    expect(group(other, "holding-values")).toBeUndefined();
    expect(other.reconciliation!.skipped).toContain("Value of each holding: the position report is dated 2030-02-27 but the unrealized gains 2030-02-28");
    const late = await planImport(host, [await report(), await position(), await realized(), await held(undefined, {}, "March 1, 2030")]);
    expect(group(late, "holding-values")).toBeUndefined();
    expect(late.reconciliation!.skipped).toContainEqual(expect.stringMatching(/^Units held by each account: the unrealized gains are dated 2030-03-01/));
  });

  it("values a day with the units, prices and rate of that day", async () => {
    const { activities } = (await planImport(host, await all())).normalized!;
    const day = (date: string, close: number, currency: string) => ({ date, low: new Decimal(close), high: new Decimal(close), close: new Decimal(close), currency });
    const input: ValuationInput = {
      activities, accountCurrency: new Map([[P, "CAD"]]), splits: [], coveredTo: "2030-02-28",
      prices: new Map([["XLB@US", [day("2030-01-10", 60, "USD"), day("2030-01-31", 65, "USD"), day("2030-02-28", 70, "USD")]], ["ZCS@CA", [day("2030-01-10", 14, "CAD"), day("2030-01-31", 14, "CAD"), day("2030-02-28", 14.1, "CAD")]]]),
      rates: { base: "CAD", source: "test", rates: new Map([["USD", [{ date: "2030-01-10", rate: "1.40" }, { date: "2030-01-31", rate: "1.42" }, { date: "2030-02-28", rate: "1.44" }]]]) },
    };
    const xlb = (date: string) => valueOn(input, date).holdings.find((h) => h.security === "XLB@US")!;
    expect([xlb("2030-01-10"), xlb("2030-02-28")].map((h) => [h.units, h.rate, h.value])).toEqual([["10", "1.4", "840.00"], ["18", "1.44", "1814.40"]]);
    // The last day's figure is not held against the month before, and one after the reports is not compared at all.
    expect(compareMonthEnds(input, [{ period: "2030-01", endingValue: "10053" }])[0]).toMatchObject({ date: "2030-01-31", status: "within", rebuilt: "10053.40" });
    const march = { ...input, prices: new Map([["XLB@US", [day("2030-03-29", 71, "USD")]]]) };
    expect(compareMonthEnds(march, [{ period: "2030-03", endingValue: "10000" }])[0]).toMatchObject({ status: "incomplete", missing: ["transactions after 2030-02-28"] });
  });
});

describe("importing again", () => {
  it("adds nothing when the same reports come again", async () => {
    await importAll(...await all());
    const before = JSON.stringify(host.rows);
    expect(await planImport(host, await all())).toMatchObject({ toCreate: [], toReplace: [], blockers: [] });
    expect(JSON.stringify(host.rows)).toBe(before);
  });

  it("ends the same month by month as all at once", async () => {
    const essence = (h: FakeHost) => h.rows.map((r) => [r.activityType, r.date, r.assetId, r.quantity, r.amount, r.currency].join("|")).sort();
    await importAll(await firstMonth());
    await importAll(...await all());
    const once = new FakeHost();
    await commitImport(once, await planImport(once, await all()));
    expect(essence(host)).toEqual(essence(once));
  });
});

it("leaves accounts that come in a CAD and USD pair as they are", async () => {
  const usd: Row[] = [
    ["2030/01/05", "2030/01/05", "", "CAD/USD 9ZZ1D @ 1.40000", "FX", "", "1,000.00"],
    ["2030/01/08", "2030/01/09", "XLB", `${XLB} - @EEE111 UNSOLICITED`, "BUY", "10", "-650.00"],
    ["2030/01/15", "2030/01/15", "XLB", `${XLB} FOR INCOME (NRT DEDUCTED)`, "DIVFI", "", "20.00"],
    ["2030/01/15", "2030/01/15", "XLB", `${XLB} FED TAX WITHHELD`, "DIVWT", "", "-3.00"],
  ];
  const accounts = [
    account("9ZZ1D", "Cash-D", "CAD", [["2030/01/03", "2030/01/03", "", "EFT", "ETIN", "", "2,000.00"], ["2030/01/05", "2030/01/05", "", "CAD/USD 9ZZ1F @ 1.40000", "FX", "", "-1,400.00"]]),
    account("9ZZ1F", "Cash USD-F", "USD", usd), resp([...january, ...february]),
  ];
  const plan = await planImport(host, [await read(activityPdf(activity({ accounts })))]);
  expect(plan.blockers).toEqual([]);
  await commitImport(host, plan);
  const currencyOf = new Map(host.accountRows.map((a) => [a.id, a.currency]));
  expect(host.accountRows.map((a) => [a.accountNumber, a.currency])).toEqual([["9ZZ1D", "CAD"], ["9ZZ1F", "USD"], [P, "CAD"]]);
  expect(host.rows.filter((r) => r.currency !== currencyOf.get(r.accountId))).toEqual([]);
  // Only the pair converts between its own accounts, as one linked transfer.
  expect(host.rows.filter((r) => r.activityType.startsWith("TRANSFER")).map((r) => [r.activityType, r.currency, r.amount, Boolean(r.group)]))
    .toEqual([["TRANSFER_OUT", "CAD", "1400", true], ["TRANSFER_IN", "USD", "1000", true]]);
  const cash = replay(plan.normalized!.activities).cash;
  expect(["9ZZ1D", "9ZZ1F", P].map((id) => cash.get(id)!.toFixed(2))).toEqual(["600.00", "367.00", CASH.february]);
});
