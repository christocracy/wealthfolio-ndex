import { beforeEach, describe, expect, it } from "vitest";
import { parseDocument } from "../../src/ingestion/parse-document";
import { INCOMPLETE } from "../../src/persistence/batches";
import { commitImport, planImport, undoImport } from "../../src/persistence/import-service";
import { readStatus } from "../../src/persistence/monthly-service";
import type { PerformanceReport } from "../../src/ingestion/types";
import { checkValuation, readHoldings, savedReports } from "../../src/persistence/valuation-service";
import { leaveUnfinished } from "../support/cut-off";
import { FakeHost } from "../support/fake-host";
import { activityPdf, performancePdf, positionPdf } from "../support/ndex-pdf";
import { activity, positions } from "../support/scenario";

/** The invented household ends February with this total, printed on its position report. */
const total = positions().at(-1)!.market;
const whole = Math.round(Number(total.replace(/,/g, ""))).toLocaleString("en-US");
const months = async (february = whole) => parseDocument("p.pdf", await performancePdf([
  ["February 2030", "0", "0", "0", "0", february, "0", "1.00%", "2.00%"]]));

let host: FakeHost;
let tick = 0;
const save = async (...documents: Awaited<ReturnType<typeof parseDocument>>[]) =>
  (await commitImport(host, await planImport(host, documents), undefined, new Date(Date.UTC(2030, 2, 1, 0, 0, tick++)))).batch;
const all = async (february?: string) => [
  await parseDocument("a.pdf", await activityPdf(activity())),
  await parseDocument("h.pdf", await positionPdf("February 28, 2030", "1.4000", positions())),
  await months(february),
];

beforeEach(() => {
  host = new FakeHost();
  // Closing prices as the position report prints them. XLB split 2:1 in January.
  for (const [id, close] of [["CLF|CAD", 18], ["CLF|USD", 75], ["ZCS|CAD", 14], ["VCIT|USD", 82], ["XLB|USD", 50], ["EWL|USD", 45]] as const)
    host.priceTable.set(id, [["2030-01-24", close], ["2030-01-25", close], ["2030-02-28", close]]);
  host.bankOfCanada = [["2030-01-02", "1.4000"], ["2030-01-24", "1.4000"], ["2030-02-28", "1.4000"]];
});

describe("comparing month-ends with NDEX", () => {
  it("rebuilds the reported total from transactions, prices and rates", async () => {
    await save(...await all());
    host.ownTotals.set("2030-02-28", 123.456);
    const result = await checkValuation(host);
    expect(result).toMatchObject({ rateSource: "Bank of Canada", warnings: [] });
    expect(result.months).toHaveLength(1);
    expect(result.months[0]).toMatchObject({ date: "2030-02-28", status: "within", rebuilt: total.replace(/,/g, ""), wealthfolio: "123.46" });
    expect(result.position).toMatchObject({ reported: total.replace(/,/g, ""), atReportPrices: total.replace(/,/g, ""), priceEffect: "0.00" });
  });

  it("changes nothing in Wealthfolio, and sends the bank only dates", async () => {
    await save(...await all());
    const before = JSON.stringify([host.rows, host.accountRows, [...host.kv]]);
    await checkValuation(host);
    expect(JSON.stringify([host.rows, host.accountRows, [...host.kv]])).toBe(before);
    expect(host.requests).toEqual(["https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?start_date=2029-12-15&end_date=2030-02-28"]);
  });

  it("falls back to Wealthfolio's rates, and says so, when the bank is not approved", async () => {
    await save(...await all());
    host.bankOfCanada = Object.assign(new Error("refused"), { code: "ADDON_HOST_NOT_APPROVED" });
    const result = await checkValuation(host);
    expect(result.rateSource).toBe("Wealthfolio");
    expect(result.warnings).toEqual([expect.stringMatching(/not approved to contact the Bank of Canada/)]);
    expect(result.months[0]!.rebuilt).toBe(total.replace(/,/g, ""));
  });

  it("gives no total when a holding has no price", async () => {
    await save(...await all());
    host.priceTable.delete("EWL|USD");
    const result = await checkValuation(host);
    expect(result.months[0]).toMatchObject({ status: "incomplete", rebuilt: null, missing: ["price of 20 units of EWL (US)"] });
    expect(result.position!.priceEffect).toBeNull();
    expect(result.position!.atReportPrices).toBe(total.replace(/,/g, "")); // units are still proven
  });

  it("shows a difference as it is", async () => {
    await save(...await all("50,000"));
    expect((await checkValuation(host)).months[0]).toMatchObject({ status: "outside", reported: "50000", rebuilt: total.replace(/,/g, "") });
  });

  it("uses a split added by hand in Wealthfolio to correct rescaled prices", async () => {
    await save(...await all());
    // The provider rescaled ZCS for a 1-for-2 consolidation in March, which NDEX has not reported.
    host.priceTable.set("ZCS|CAD", ["2030-01-03", "2030-01-20", "2030-02-28", "2030-03-04"].map((d) => [d, 28] as const));
    const wrong = await checkValuation(host);
    expect(wrong.prices.filter((p) => p.status === "disagrees")).toEqual([expect.objectContaining({ security: "ZCS@CA", typicalRatio: "0.500" })]);
    expect(wrong.months[0]!.status).toBe("outside");
    const zcs = host.rows.find((r) => r.assetSymbol === "ZCS")!;
    host.rows.push({ ...zcs, id: "own", activityType: "SPLIT", amount: "0.5", quantity: null, unitPrice: null, date: "2030-03-04T00:00:00+00:00", sourceRecordId: undefined, metadata: undefined } as never);
    const right = await checkValuation(host);
    expect(right.prices.every((p) => p.status !== "disagrees")).toBe(true);
    expect(right.months[0]).toMatchObject({ status: "within", rebuilt: total.replace(/,/g, "") });
  });

  it("goes by the newest position report and summary, also when older ones are printed or imported later", async () => {
    const returns = (ytd: string) => performancePdf([["February 2030", "0", "0", "0", "0", whole, "0", "1.00%", "2.00%"]], { ytd, begin: "0", end: whole });
    await save((await all())[0]!, await parseDocument("h.pdf", await positionPdf("February 28, 2030", "1.4000", positions())), await parseDocument("p.pdf", await returns("1.50%")));
    const january = await parseDocument("p.pdf", await returns("0.50%"));
    for (const s of january.sections) { s.header.periodEnd = "2030-01-31"; if (s.kind === "ror-summary") s.endingDate = "2030-01-31"; else (s as PerformanceReport).months = []; }
    await save(await parseDocument("h.pdf", await positionPdf("January 31, 2030", "1.4000", positions())), january);
    const { position, returns: summary } = await savedReports(host);
    expect([position!.header.periodEnd, summary!.endingDate]).toEqual(["2030-02-28", "2030-02-28"]);
  });

  it("prices the security that you changed an activity to, not the one that NDEX reported", async () => {
    await save(...await all());
    Object.assign(host.rows.find((r) => r.activityType === "BUY" && r.assetSymbol === "ZCS")!, { assetSymbol: "VFV", assetId: "VFV|CAD" });
    expect((await checkValuation(host)).months[0]).toMatchObject({ status: "incomplete", missing: ["price of 1000 units of VFV (Canada)"] });
    host.priceTable.set("VFV|CAD", [["2030-01-24", 100], ["2030-02-28", 100]]);
    const { months: [month], prices } = await checkValuation(host);
    expect(Number(month!.rebuilt) - Number(total.replace(/,/g, ""))).toBeCloseTo(1000 * (100 - 14), 2);
    expect(prices.map((p) => p.security)).toContain("VFV@CA");
  });

  it("keeps a split ratio that you corrected, however unusual it is", async () => {
    await save(...await all());
    const ratios = async () => (await readHoldings(host, () => {})).splits.map((s) => s.ratio);
    expect(await ratios()).toEqual(["2"]);
    host.rows.find((r) => r.activityType === "SPLIT")!.amount = "1.97";
    expect(await ratios()).toEqual(["1.97"]);
  });

  it("does not change while an activity is in another account of yours, whatever its currency", async () => {
    await save(...await all());
    const mine = await host.accounts.create({ name: "Old broker", currency: "USD", trackingMode: "TRANSACTIONS" });
    const cash = host.accountRows.find((a) => a.accountNumber === "9ZZ1D")!;
    host.rows.filter((r) => r.accountId === cash.id).pop()!.accountId = mine.id;
    expect((await checkValuation(host)).months[0]!.rebuilt).toBe(total.replace(/,/g, ""));
  });

  it("gives no figures while an account is archived, but does not mind a changed number", async () => {
    await save(...await all());
    const rrsp = host.accountRows.find((a) => a.accountNumber === "9ZZ1M")!;
    rrsp.accountNumber = "RRSP";
    expect((await checkValuation(host)).months[0]!.rebuilt).toBe(total.replace(/,/g, ""));
    rrsp.isArchived = true;
    // Money moved to it would look like a loss in the other accounts.
    await expect(checkValuation(host)).rejects.toThrow(/^NDEX account 9ZZ1M is archived or deleted .* hide it instead/);
  });

  it("ignores a month that was still running when NDEX made the return report", async () => {
    const [transactions] = await all();
    const running = await parseDocument("p.pdf", await performancePdf([
      ["January 2030", "0", "0", "0", "0", "70,000", "0", "1.00%", "2.00%"], ["February 2030", "70,000", "0", "0", "0", "50,000", "0", "1.00%", "2.00%"]]));
    for (const s of running.sections) s.header.periodEnd = "2030-02-14";
    await save(transactions!, running);
    expect((await checkValuation(host)).months.map((m) => m.date.slice(0, 7))).toEqual(["2030-01"]);
  });

  it("does not count a month whose reports NDEX printed before its last day, until they come again", async () => {
    const printed = async (createdOn: string) => {
      const documents = await all();
      for (const { header } of documents.flatMap((d) => d.sections)) header.createdOn = createdOn;
      return documents.map((d) => ({ ...d, sha256: `${d.sha256} ${createdOn}` }));
    };
    const [early, final] = [await printed("2030-02-12T09:00:00"), await printed("2030-03-01T09:00:00")];
    await save(...early);
    expect(await readStatus(host, "2030-03-04")).toMatchObject({ month: "2030-02", due: true, reports: [{ have: false }, { have: false }, { have: false }] });
    expect((await savedReports(host)).months).toEqual([]);
    // Not a figure has changed since.
    expect(await planImport(host, final)).toMatchObject({ toCreate: [], toReplace: [], coversMore: true, snapshots: [{ kind: "position" }, { kind: "performance" }], blockers: [] });
    await save(...final);
    expect(await readStatus(host, "2030-03-04")).toMatchObject({ month: "2030-03", due: false });
    for (const documents of [early, final]) expect(await planImport(host, documents)).toMatchObject({ coversMore: false, snapshots: [] });
    // Both can come at once, in any order.
    for (const documents of [[...early.slice(1), ...final], [...final, ...early.slice(1)]]) {
      host = new FakeHost();
      await save(...documents);
      expect(await readStatus(host, "2030-03-04")).toMatchObject({ month: "2030-03", due: false });
    }
  });

  it.each(["2030-02-12T09:00:00", "2030-02-28T09:00:00"])("does not count a position report for a later day that NDEX printed early, at %s", async (early) => {
    const at = async (day: string, createdOn: string) => {
      const report = await parseDocument("h.pdf", await positionPdf(day, "1.4000", positions()));
      report.sections[0]!.header.createdOn = createdOn;
      return report;
    };
    await save((await all())[0]!, await at("February 28, 2030", "2030-03-01T09:00:00"));
    await save(await at("April 30, 2030", early));
    expect((await savedReports(host)).position!.header.periodEnd).toBe("2030-02-28");
  });

  it("takes a month from the report that NDEX printed last, in whatever order they were imported", async () => {
    const [transactions] = await all();
    const printed = async (createdOn: string, periodEnd: string, january: string) => {
      const document = await parseDocument("p.pdf", await performancePdf([["January 2030", "0", "0", "0", "0", january, "0", "1.00%", "2.00%"]]));
      for (const { header } of document.sections) Object.assign(header, { createdOn, periodEnd });
      return document;
    };
    await save(transactions!, await printed("2030-03-10", "2030-02-28", "70,000"));
    await save(await printed("2030-02-10", "2030-01-31", "60,000"));
    expect((await checkValuation(host)).months.map((m) => m.reported)).toEqual(["70000"]);
  });

  it("says so while an import is not finished", async () => {
    await save(...await all());
    expect((await checkValuation(host)).warnings).not.toContain(INCOMPLETE);
    await leaveUnfinished(host);
    expect((await checkValuation(host)).warnings).toContain(INCOMPLETE);
    host = new FakeHost();
    await leaveUnfinished(host);
    await expect(checkValuation(host)).rejects.toThrow("An import is not finished. Finish or undo it");
  });

  it("needs an import first, and forgets an undone one", async () => {
    await expect(checkValuation(host)).rejects.toThrow(/Import a Client Activity Report first/);
    const batch = await save(...await all());
    await undoImport(host, batch.id);
    await expect(checkValuation(host)).rejects.toThrow(/Import a Client Activity Report first/);
  });
});
