import { beforeEach, describe, expect, it } from "vitest";
import { parseDocument } from "../../src/ingestion/parse-document";
import type { ParsedDocument } from "../../src/ingestion/types";
import { listBatches, readBatch } from "../../src/persistence/batches";
import { commitImport, planImport, undoImport } from "../../src/persistence/import-service";
import { dyingHost } from "../support/cut-off";
import { FakeHost } from "../support/fake-host";
import { savedReports } from "../../src/persistence/valuation-service";
import { activityPdf, performancePdf, positionPdf, type AccountSpec, type MonthSpec } from "../support/ndex-pdf";
import { account, accounts, activity, positions } from "../support/scenario";

const reports = async (specs: AccountSpec[] = accounts(), over = {}) => [
  await parseDocument("a.pdf", await activityPdf(activity({ accounts: specs, ...over }))),
];
const withPositions = async () => [
  ...(await reports()), await parseDocument("h.pdf", await positionPdf("February 28, 2030", "1.4000", positions())),
];
/** NDEX's returns, with the summary page that it attaches to other reports too. */
const performance = async (ytd: string) => parseDocument("p.pdf", await performancePdf(
  [["January 2030", "0", "100", "0", "100", "101", "1", "1.00%", "2.00%"]], { ytd, begin: "0", end: "101" }));
let tick = 0;
const later = () => new Date(Date.UTC(2030, 2, 1, 0, 0, tick++));

let host: FakeHost;
beforeEach(() => { host = new FakeHost(); });

describe("import", () => {
  it("previews without writing anything", async () => {
    const plan = await planImport(host, await withPositions());
    expect(plan.blockers).toEqual([]);
    expect(plan.toCreate.length).toBeGreaterThan(30);
    expect([host.accountRows, host.rows, [...host.kv]]).toEqual([[], [], []]);
  });

  it("imports, links transfers and verifies what was saved", async () => {
    const plan = await planImport(host, await withPositions());
    const outcome = await commitImport(host, plan, undefined, later());
    expect(outcome).toMatchObject({ verified: true, batch: { status: "complete", imported: plan.toCreate.length } });
    const legs = host.rows.filter((r) => (r.metadata as any).addons["ndex-importer"].flow === "internal");
    expect(legs.length).toBe(6);
    expect(legs.every((l) => l.group)).toBe(true);
    expect(host.accountRows.map((a) => a.group)).toEqual(["Non-registered", "Non-registered", "RRSP", "TFSA", "RESP"]);
    expect([...host.kv.values()].join()).not.toContain("JANE SAMPLE");
  });

  it("imports nothing the second time", async () => {
    await commitImport(host, await planImport(host, await reports()), undefined, later());
    const count = host.rows.length;
    const again = await planImport(host, await reports());
    expect(again).toMatchObject({ toCreate: [], alreadyPresent: count, blockers: [] });
    expect((await commitImport(host, again, undefined, later())).batch.imported).toBe(0);
    expect(host.rows).toHaveLength(count);
  });

  it("adds only the new rows of an overlapping report", async () => {
    // January first, then February with its own opening balances and one overlapping day range.
    const split = (keep: (d: string) => boolean, openings?: AccountSpec[]) => accounts().map((a, i) =>
      account(a.id, a.label, a.currency, a.rows.filter((r) => keep(r[0])), openings?.[i]!.closing));
    const january = split((d) => d < "2030/02/01");
    await commitImport(host, await planImport(host, await reports(january, { end: "January 31, 2030", closingDate: "2030/01/31" })), undefined, later());
    const before = host.rows.length;

    const untilMid = split((d) => d < "2030/01/16");
    const overlapping = split((d) => d >= "2030/01/16", untilMid);
    const plan = await planImport(host, await reports(overlapping, { start: "January 16, 2030", openingDate: "2030/01/15" }));
    expect(plan.blockers).toEqual([]);
    expect(plan.alreadyPresent).toBeGreaterThan(0);
    expect((await commitImport(host, plan, undefined, later())).verified).toBe(true);
    expect(host.rows.length).toBe(before + plan.toCreate.length);
    expect(host.rows).toHaveLength((await planImport(new FakeHost(), await reports())).toCreate.length);
  });

  it.each([["trade", 0], ["settlement", 1]] as const)("continues over a trade that settles next month, when reports go by %s date", async (_, column) => {
    const rows: AccountSpec["rows"] = [
      ["2030/01/10", "2030/01/10", "", "EFT", "ETIN", "", "500.00"],
      ["2030/01/20", "2030/01/21", "ZCS", "BMO SHORT CORP BD", "BUY", "5", "-70.00"],
      ["2030/01/31", "2030/02/01", "ZCS", "BMO SHORT CORP BD", "BUY", "10", "-140.00"],
      ["2030/02/12", "2030/02/13", "ZCS", "BMO SHORT CORP BD", "SELL", "-15", "215.00"],
    ];
    const part = async (from: string, to: string, over = {}) => {
      const cash = rows.filter((r) => r[column] < from).reduce((s, r) => s + Number(r[6]), 0);
      return reports([account("9ZZ1D", "Cash-D", "CAD", rows.filter((r) => r[column] >= from && r[column] <= to), cash.toFixed(2))], over);
    };
    await commitImport(host, await planImport(host, await part("2030/01/01", "2030/01/31", { end: "January 31, 2030", closingDate: "2030/01/31" })), undefined, later());
    const february = () => part("2030/02/01", "2030/02/28", { start: "February 1, 2030", openingDate: "2030/01/31" });
    const plan = await planImport(host, await february());
    expect(plan.blockers).toEqual([]);
    expect((await commitImport(host, plan, undefined, later())).verified).toBe(true);
    expect(host.rows).toHaveLength(4);
    // The next report overlaps this one, and now the straddling trade is already stored.
    expect(await planImport(host, await february())).toMatchObject({ blockers: [], toCreate: [], alreadyPresent: 1 + column });
    // A shorter report again: what it rightly leaves out has not vanished.
    const again = await planImport(host, await part("2030/01/01", "2030/01/31", { end: "January 31, 2030", closingDate: "2030/01/31" }));
    expect(again).toMatchObject({ blockers: [], toCreate: [] });
    expect((await commitImport(host, again, undefined, later())).verified).toBe(true);
  });

  it("continues over a trade that settles next month although NDEX booked something else late", async () => {
    const cash = (rows: AccountSpec["rows"], opening: string, over = {}) => reports([account("9ZZ1D", "Cash-D", "CAD", rows, opening)], over);
    // January counts the trade. A deposit with a date of January shows up only in February.
    await commitImport(host, await planImport(host, await cash([["2030/01/20", "2030/01/20", "", "EFT", "ETIN", "", "100.00"], ["2030/01/31", "2030/02/01", "ZCS", "BMO SHORT CORP BD", "BUY", "5", "-70.00"]],
      "0.00", { end: "January 31, 2030", closingDate: "2030/01/31" })), undefined, later());
    const plan = await planImport(host, await cash([["2030/01/25", "2030/02/05", "", "EFT", "ETIN", "", "25.00"]], "30.00", { start: "February 1, 2030", openingDate: "2030/01/31" }));
    expect((await commitImport(host, plan, undefined, later())).verified).toBe(true);
  });

  it("stops when a report between two others was never imported, although no cash is missing", async () => {
    // 1,000.00 comes in every month and is spent to the cent, so each month opens and closes with nothing.
    const month = (n: string, start: string, end: string, opening: string, closing: string) => reports([account("9ZZ1D", "Cash-D", "CAD", [
      [`2030/${n}/10`, `2030/${n}/10`, "", "EFT", "ETIN", "", "1,000.00"], [`2030/${n}/10`, `2030/${n}/11`, "ZCS", "BMO SHORT CORP BD", "BUY", "100", "-1,000.00"],
    ])], { start, end, openingDate: opening, closingDate: closing });
    await commitImport(host, await planImport(host, await month("01", "January 1, 2030", "January 31, 2030", "2029/12/31", "2030/01/31")), undefined, later());
    const march = await month("03", "March 1, 2030", "March 31, 2030", "2030/02/28", "2030/03/31");
    expect((await planImport(host, march)).blockers).toEqual(["This report starts on 2030-03-01, but the last one before it ends on 2030-01-31. Export it again from 2030-01-01"]);
    await commitImport(host, await planImport(host, await month("02", "February 1, 2030", "February 28, 2030", "2030/01/31", "2030/02/28")), undefined, later());
    expect((await commitImport(host, await planImport(host, march), undefined, later())).verified).toBe(true);
    // The 30th and 31st are a weekend, on which nothing is booked.
    for (const [day, stops] of [["29", 0], ["28", 1]] as const) {
      host = new FakeHost();
      await commitImport(host, await planImport(host, await month("03", "March 1, 2030", `March ${day}, 2030`, "2030/02/28", `2030/03/${day}`)), undefined, later());
      expect((await planImport(host, await month("04", "April 1, 2030", "April 30, 2030", "2030/03/31", "2030/04/30"))).blockers).toHaveLength(stops);
    }
  });

  it("counts days on which nothing was booked, so that the next report can follow", async () => {
    const day = "2030/02/05";
    const until = (n: string) => reports([account("9ZZ1D", "Cash-D", "CAD", [[day, day, "", "EFT", "ETIN", "", "25.00"]])], { end: `February ${n}, 2030`, closingDate: `2030/02/${n}` });
    const march = await reports([account("9ZZ1D", "Cash-D", "CAD", [], "25.00")], { start: "March 1, 2030", end: "March 31, 2030", openingDate: "2030/02/28", closingDate: "2030/03/31" });
    await commitImport(host, await planImport(host, await until("20")), undefined, later());
    expect((await planImport(host, march)).blockers).toHaveLength(1);
    const quiet = await planImport(host, await until("28"));
    expect(quiet).toMatchObject({ toCreate: [], toReplace: [], snapshots: [], blockers: [], coversMore: true });
    await commitImport(host, quiet, undefined, later());
    expect([(await planImport(host, await until("28"))).coversMore, (await planImport(host, march)).blockers]).toEqual([false, []]);
  });

  it("does not call an import complete when Wealthfolio left something out or saved a draft", async () => {
    const { import: imports } = host.activities;
    host.activities.import = async (rows) => { const result = await imports(rows.slice(1)); host.rows[0]!.status = "DRAFT"; return result; };
    const plan = await planImport(host, await reports());
    const { batch, verified } = await commitImport(host, plan, undefined, later());
    expect([verified, batch.status]).toEqual([false, "failed"]);
    expect(batch.problems).toEqual(expect.arrayContaining([`1 of ${plan.toCreate.length} activities were not imported`, "Wealthfolio saved 1 activities as drafts, so they do not count yet"]));
  });

  it("refuses a report that starts after a gap", async () => {
    const specs = accounts().map((a) => account(a.id, a.label, a.currency, [], "100.00"));
    const plan = await planImport(host, await reports(specs));
    expect(plan.reconciliation!.groups.find((g) => g.id === "continuity")!.checks.every((c) => !c.ok)).toBe(true);
    expect(plan.blockers).toEqual(["Balances or units do not reconcile with the reports. The opening cash is not what was imported up to then. Export a report that starts earlier"]);
    await expect(commitImport(host, plan)).rejects.toThrow();
  });

  it("replaces a purchase that a later report shows was cancelled, and undo brings it back", async () => {
    const day = "2030/01/20";
    const buy: AccountSpec["rows"][number] = [day, day, "ZCS", "BMO SHORT CORP BD", "BUY", "5", "-70.00"];
    const fund: AccountSpec["rows"][number] = [day, day, "", "EFT", "ETIN", "", "100.00"];
    const cancel: AccountSpec["rows"][number] = [day, day, "ZCS", "BMO SHORT CORP BD", "CXLBUY", "-5", "70.00"];
    await commitImport(host, await planImport(host, await reports([account("9ZZ1D", "Cash-D", "CAD", [fund, buy])])), undefined, later());
    const plan = await planImport(host, await reports([account("9ZZ1D", "Cash-D", "CAD", [fund, buy, cancel])]));
    expect(plan).toMatchObject({ toReplace: [{ details: { activityType: "BUY" } }], toCreate: [], blockers: [] });
    const { batch, verified } = await commitImport(host, plan, undefined, later());
    expect(verified).toBe(true);
    expect(host.rows.map((r) => r.activityType)).toEqual(["DEPOSIT"]);
    await undoImport(host, batch.id);
    expect(host.rows.map((r) => r.activityType)).toEqual(["DEPOSIT", "BUY"]);
  });

  it("replaces hundreds of activities at once, although Wealthfolio limits the size of a stored record", async () => {
    const day = "2030/01/20";
    const rows = (code: string, sign: string, back: string): AccountSpec["rows"] => Array.from({ length: 300 }, (_, i) =>
      [day, day, "ZCS", "BMO SHORT CORP BD INDX ETF", code, `${sign}${i + 1}`, `${back}${(i + 1) * 14}.00`]);
    const buys = rows("BUY", "", "-");
    await commitImport(host, await planImport(host, await reports([account("9ZZ1D", "Cash-D", "CAD", buys)])), undefined, later());
    const before = JSON.stringify(host.rows.map((r) => [r.date, r.quantity, r.amount, r.sourceRecordId]).sort());
    const plan = await planImport(host, await reports([account("9ZZ1D", "Cash-D", "CAD", [...buys, ...rows("CXLBUY", "-", "")])]));
    expect(plan.toReplace).toHaveLength(300);
    const { batch, verified } = await commitImport(host, plan, undefined, later());
    expect([verified, host.rows.length]).toEqual([true, 0]);
    await undoImport(host, batch.id);
    expect(JSON.stringify(host.rows.map((r) => [r.date, r.quantity, r.amount, r.sourceRecordId]).sort())).toBe(before);
  });

  it("stops when NDEX drops a row that was imported", async () => {
    await commitImport(host, await planImport(host, await reports()), undefined, later());
    const specs = accounts();
    specs[4] = account("9ZZ1P", "RESP-P", "CAD", specs[4]!.rows.slice(0, 3));
    expect((await planImport(host, await reports(specs))).blockers)
      .toEqual([expect.stringMatching(/^NDEX no longer reports some .* earlier: 9ZZ1P 2030-01-07 deposit 2500; 9ZZ1P 2030-02-24 deposit 500\. Delete them in Wealthfolio, then drop this report in again$/)]);
  });

  it("blocks an account in the wrong currency", async () => {
    await host.accounts.create({ name: "x", accountNumber: "9ZZ1D", currency: "USD", trackingMode: "TRANSACTIONS" });
    expect((await planImport(host, await reports())).blockers[0]).toMatch(/is in USD, but NDEX reports CAD/);
  });
});

describe("behaviour found against a real server", () => {
  const save = async (documents: ParsedDocument[]) => commitImport(host, await planImport(host, documents), undefined, later());

  it("sends a symbol on every row and creates accounts on average cost", async () => {
    await save(await reports());
    expect(host.accountRows.every((a) => JSON.parse(a.meta!).accounting.costBasisMethod === "WAC")).toBe(true);
  });

  it("looks up each US ticker once, however many rows it has", async () => {
    await save(await reports());
    expect(host.rows.filter((r) => r.assetSymbol === "XLB").length).toBeGreaterThan(1);
    expect([...host.lookups].sort()).toEqual(["CLF", "EWL", "VCIT", "XLB"]);
  });

  it("does not mistake its own transfer links for edits", async () => {
    await save(await reports());
    expect(host.rows.some((r) => r.isUserModified)).toBe(true);
    const again = await planImport(host, await reports());
    expect(again.diagnostics.filter((d) => d.code === "EDITED")).toEqual([]);
  });

  it("keeps a book cost that was added by hand", async () => {
    await save(await reports());
    const transfer = host.rows.find((r) => r.activityType === "TRANSFER_IN" && r.assetSymbol === "CLF")!;
    transfer.unitPrice = "17.25";
    const again = await planImport(host, await reports());
    expect(again).toMatchObject({ toCreate: [], toReplace: [], blockers: [] });
    expect(again.diagnostics.filter((d) => d.code === "EDITED").map((d) => d.message))
      .toEqual(["An activity dated 2030-01-02 was edited in Wealthfolio: price per unit was empty, is now 17.25. Your edit is kept"]);
    expect(transfer.unitPrice).toBe("17.25");
  });

  it("imports nothing on top of an edit that changes a balance, and names it", async () => {
    await save(await reports());
    const edited = host.rows.find((r) => r.amount === "3.1")!;
    edited.amount = "3.15";
    const { blockers } = await planImport(host, await reports());
    expect(blockers).toEqual([expect.stringMatching(/^Wealthfolio would not match NDEX after this import: 9ZZ1D has cash of (\d+\.\d+) instead of \d+\.\d+\. You edited .* cause this: 9ZZ1D 2030-01-16 interest 3\.15 \(amount was 3\.1, is now 3\.15\)$/)]);
    // The next month starts from a balance that is off by the same amount.
    const next = await reports([account("9ZZ1D", "Cash-D", "CAD", [], accounts()[0]!.closing)], { start: "March 1, 2030", end: "March 31, 2030", openingDate: "2030/02/28", closingDate: "2030/03/31" });
    expect((await planImport(host, next)).blockers).toEqual([expect.stringMatching(/^Balances or units do not reconcile with the reports\. You edited .* is now 3\.15\)$/)]);
    edited.amount = "3.1";
    expect((await planImport(host, next)).blockers).toEqual([]);
  });

  it("warns about an existing account that is not on average cost", async () => {
    await host.accounts.create({ name: "x", accountNumber: "9ZZ1D", currency: "CAD", trackingMode: "TRANSACTIONS" });
    expect((await planImport(host, await reports())).diagnostics.map((d) => d.code)).toContain("COST_METHOD");
  });

  it("saves a summary page that comes with two reports once, and not again", async () => {
    const documents = [await performance("1.00%"), await performance("1.00%")];
    expect((await planImport(host, documents)).snapshots.map((s) => s.kind).sort()).toEqual(["performance", "ror-summary"]);
    await save(documents);
    expect((await planImport(host, documents)).snapshots).toEqual([]);
  });

  it("keeps the months of a longer return report when a shorter one up to the same day comes later", async () => {
    const month = (name: string, ror: string): MonthSpec => [`${name} 2030`, "0", "100", "0", "100", "101", "1", ror, "2.00%"];
    const returns = async (...months: MonthSpec[]) => [...await reports(), await parseDocument("p.pdf", await performancePdf(months))];
    const printed = async () => (await savedReports(host)).months.map((m) => `${m.period} ${m.returnPct}`);
    await save(await returns(month("January", "1.00%"), month("February", "2.00%")));
    const { batch } = await save(await returns(month("February", "2.50%")));
    expect(await printed()).toEqual(["2030-01 1.00", "2030-02 2.50"]);
    await undoImport(host, batch.id);
    expect(await printed()).toEqual(["2030-01 1.00", "2030-02 2.00"]);
  });

  it("refuses a report in US dollars, because the comparison is in Canadian ones", async () => {
    const document = await performance("1.00%");
    for (const s of document.sections) s.header.currency = "USD";
    expect((await planImport(host, [document])).blockers).toContain("The return report is in USD. Export it from NDEX in CAD");
    // It gives no rate for Canadian dollars either, so its units and cash are not even compared.
    const [activities, held] = await withPositions();
    held!.sections[0]!.header.currency = "USD";
    expect((await planImport(host, [activities!, held!])).blockers).toEqual(["The position report is in USD. Export it from NDEX in CAD"]);
  });

  it("says what to do when the position report counts a purchase that the activity report does not show", async () => {
    const [activities, held] = await withPositions();
    const without = accounts().map((a) => account(a.id, a.label, a.currency, a.rows.filter((r) => r[2] !== "VCIT")));
    expect((await planImport(host, [...await reports(without), held!])).blockers).toEqual(["Balances or units do not reconcile with the reports. "
      + "If NDEX entered a booking after 2030-02-28 under an earlier date, the activity and position reports for that day cannot agree. Then export both again, up to a later day"]);
    expect((await planImport(host, [activities!, held!])).blockers).toEqual([]);
    // That is no reason when the activity report does not agree with itself.
    const [first, ...others] = accounts();
    expect((await planImport(host, [...await reports([{ ...first!, closing: "1.00" }, ...others]), held!])).blockers).toEqual(["Balances or units do not reconcile with the reports"]);
  });

  it("takes nothing from an older copy of saved figures", async () => {
    const [first, corrected] = [await performance("1.00%"), await performance("1.50%")];
    await save([corrected]);
    const plan = await planImport(host, [first]);
    expect(plan).toMatchObject({ snapshots: [], blockers: [] });
    expect(plan.diagnostics.map((d) => d.message)).toContain("This return report for 2030-02-28 is older than one that you imported. Nothing is taken from it");
    host = new FakeHost();
    await save([first]);
    expect((await planImport(host, [corrected])).snapshots.map((s) => s.kind)).toEqual(["ror-summary"]);
  });

  it("stops when two copies of a summary disagree", async () => {
    const plan = await planImport(host, [await performance("1.00%"), await performance("1.50%")]);
    expect(plan.diagnostics.map((d) => d.code)).toContain("CONFLICTING_REPORTS");
    expect(plan.blockers).toHaveLength(1);
  });
});

describe("an import that is cut off", () => {
  const internal = () => host.rows.filter((r) => (r.metadata as any).addons["ndex-importer"].flow === "internal");
  const history = async () => (await listBatches(host)).map((b) => b.status);
  /** As when Wealthfolio locks or quits right after or before it saves the activities. */
  const cutOff = async (documents: ParsedDocument[], saved = true) =>
    expect(commitImport(dyingHost(host, "import", saved).host, await planImport(host, documents), undefined, later())).rejects.toThrow("PROFILE_LOCKED");

  it("is finished by importing the same reports again", async () => {
    await cutOff(await withPositions());
    const saved = host.rows.length;
    expect(saved).toBeGreaterThan(30);
    // Wealthfolio links what it can itself, but no currency conversion.
    expect(internal().every((l) => l.group)).toBe(false);
    expect((await listBatches(host)).map((b) => b.status)).toEqual(["running"]);

    const plan = await planImport(host, await withPositions());
    expect(plan).toMatchObject({ toCreate: [], blockers: [], unfinished: saved });
    expect((await commitImport(host, plan, undefined, later())).verified).toBe(true);
    expect(internal()).toHaveLength(6);
    expect(internal().every((l) => l.group)).toBe(true);
    expect((await listBatches(host)).map((b) => [b.status, b.imported])).toEqual([["complete", saved], ["complete", 0]]);
    expect((await planImport(host, await withPositions())).unfinished).toBe(0);
  });

  it("is finished by the same reports in any order, although NDEX attaches the same summary page to two of them", async () => {
    const [activities, first, second] = [(await reports())[0]!, await performance("1.00%"), await performance("1.00%")];
    await cutOff([activities, second, first]);
    expect((await commitImport(host, await planImport(host, [activities, first, second]), undefined, later())).verified).toBe(true);
    expect(await history()).toEqual(["complete", "complete"]);
  });

  it("is finished by the same reports one at a time", async () => {
    const documents = [(await reports())[0]!, await performance("1.00%"), await parseDocument("h.pdf", await positionPdf("February 28, 2030", "1.4000", positions()))];
    await cutOff(documents);
    for (const document of documents) await commitImport(host, await planImport(host, [document]), undefined, later());
    expect(await history()).toEqual(["complete", "complete", "complete", "complete"]);
  });

  it("is finished by a report that ends later, even if NDEX printed that one first", async () => {
    const january = accounts().map((a) => account(a.id, a.label, a.currency, a.rows.filter((r) => r[0] < "2030/02/01")));
    const [shorter, longer] = [await reports(january, { end: "January 31, 2030", closingDate: "2030/01/31" }), await reports()];
    longer[0]!.sections[0]!.header.createdOn = "2030-03-01T09:00:00";
    shorter[0]!.sections[0]!.header.createdOn = "2030-03-02T09:00:00";
    await cutOff(shorter);
    expect((await commitImport(host, await planImport(host, longer), undefined, later())).verified).toBe(true);
    expect(await history()).toEqual(["complete", "complete"]);
  });

  it("stays open when the next report leaves out one of its accounts, but its transfers are linked", async () => {
    await cutOff(await reports());
    const plan = await planImport(host, await reports(accounts().slice(0, 1)));
    expect(plan).toMatchObject({ toCreate: [], blockers: [] });
    expect(await commitImport(host, plan, undefined, later())).toMatchObject({ verified: true, batch: { problems: [] } });
    expect(internal().every((l) => l.group)).toBe(true);
    expect((await listBatches(host)).map((b) => b.status)).toEqual(["running", "complete"]);
    await commitImport(host, await planImport(host, await reports()), undefined, later());
    expect((await listBatches(host)).map((b) => b.status)).toEqual(["complete", "complete", "complete"]);
  });

  it("stays open when a shorter report comes after it", async () => {
    const january = accounts().map((a) => account(a.id, a.label, a.currency, a.rows.filter((r) => r[0] < "2030/02/01")));
    await cutOff(await reports(), false);
    const plan = await planImport(host, await reports(january, { end: "January 31, 2030", closingDate: "2030/01/31" }));
    expect(plan).toMatchObject({ blockers: [], finishes: 0 });
    expect((await commitImport(host, plan, undefined, later())).verified).toBe(true);
    expect(await history()).toEqual(["running", "complete"]);
    await commitImport(host, await planImport(host, await reports()), undefined, later());
    expect(await history()).toEqual(["complete", "complete", "complete"]);
  });

  it("stays open when a report that starts later comes after it", async () => {
    const early: AccountSpec["rows"] = [["2030/01/10", "2030/01/10", "", "EFT", "ETIN", "", "70.00"], ["2030/01/10", "2030/01/10", "ZCS", "BMO SHORT CORP BD", "BUY", "5", "-70.00"]];
    const late: AccountSpec["rows"] = [["2030/01/20", "2030/01/20", "", "EFT", "ETIN", "", "25.00"]];
    await cutOff(await reports([account("9ZZ1D", "Cash-D", "CAD", [...early, ...late])]), false);
    // Opening cash of 0.00 cannot show that the deposit and the purchase before it are missing.
    const plan = await planImport(host, await reports([account("9ZZ1D", "Cash-D", "CAD", late)], { start: "January 16, 2030", openingDate: "2030/01/15" }));
    expect(plan).toMatchObject({ blockers: [], finishes: 0 });
    expect((await commitImport(host, plan, undefined, later())).verified).toBe(true);
    expect(await history()).toEqual(["running", "complete"]);
  });

  it("is finished even when its accounts were deleted by hand", async () => {
    await cutOff(await reports());
    [host.accountRows, host.rows] = [[], []];
    await commitImport(host, await planImport(host, await reports()), undefined, later());
    expect(await history()).toEqual(["complete", "complete"]);
  });

  it("is open again once the import that finished it is undone", async () => {
    await cutOff(await reports(), false);
    const { batch } = await commitImport(host, await planImport(host, await reports()), undefined, later());
    expect(await history()).toEqual(["complete", "complete"]);
    await undoImport(host, batch.id);
    expect([await history(), host.rows]).toEqual([["running", "undone"], []]);
  });

  it("stays open while one of its reports was never saved", async () => {
    const { set } = host.storage;
    host.storage.set = async (k, v) => { if (k.startsWith("report.")) throw new Error("Connection lost"); await set(k, v); };
    await expect(commitImport(host, await planImport(host, await withPositions()), undefined, later())).rejects.toThrow("Connection lost");
    host.storage.set = set;
    expect((await commitImport(host, await planImport(host, await reports()), undefined, later())).verified).toBe(true);
    expect((await listBatches(host)).map((b) => b.status)).toEqual(["failed", "complete"]);
    await commitImport(host, await planImport(host, await withPositions()), undefined, later());
    expect((await listBatches(host)).map((b) => b.status)).toEqual(["complete", "complete", "complete"]);
  });

  it("can be undone, before or after it is finished", async () => {
    await cutOff(await reports());
    await undoImport(host, (await listBatches(host))[0]!.id);
    expect(host.rows).toEqual([]);
    await cutOff(await reports());
    await commitImport(host, await planImport(host, await reports()), undefined, later());
    for (const b of (await listBatches(host)).filter((x) => x.status !== "undone").reverse()) await undoImport(host, b.id);
    expect(host.rows).toEqual([]);
  });

  it("keeps its month in the history when only figures had to be finished", async () => {
    const figures = [await parseDocument("h.pdf", await positionPdf("February 28, 2030", "1.4000", positions()))];
    const { set } = host.storage;
    host.storage.set = async (k, v) => { if (v.includes('"status":"complete"')) throw new Error("PROFILE_LOCKED"); await set(k, v); };
    await expect(commitImport(host, await planImport(host, figures), undefined, later())).rejects.toThrow("PROFILE_LOCKED");
    host.storage.set = set;
    await commitImport(host, await planImport(host, figures), undefined, later());
    expect((await listBatches(host)).map((b) => [b.status, b.periodEnd])).toEqual([["complete", "2030-02-28"], ["complete", "2030-02-28"]]);
  });

  it("is not finished by an earlier import of the same report", async () => {
    const documents = await reports();
    await commitImport(host, await planImport(host, documents), undefined, later());
    // Deleted by hand. The import that brings it back is cut off.
    host.rows = host.rows.filter((r) => r.activityType !== "INTEREST");
    await expect(commitImport(dyingHost(host, "import", false).host, await planImport(host, documents), undefined, later())).rejects.toThrow("PROFILE_LOCKED");
    const other = [await parseDocument("p.pdf", await performancePdf([["January 2030", "0", "100", "0", "100", "101", "1", "1.00%", "2.00%"]]))];
    await commitImport(host, await planImport(host, other), undefined, later());
    expect(await history()).toEqual(["complete", "running", "complete"]);
  });

  it("is not finished by an older copy of its return report", async () => {
    const returns = async (month: string) => parseDocument("p.pdf", await performancePdf([["January 2030", "0", "100", "0", "100", "101", "1", month, "2.00%"]]));
    const older = await returns("1.00%");
    const documents = [...await reports(), await returns("1.10%")];
    await expect(commitImport(dyingHost(host, "import", true).host, await planImport(host, documents), undefined, later())).rejects.toThrow("PROFILE_LOCKED");
    for (const other of [[older], await reports()]) await commitImport(host, await planImport(host, other), undefined, later());
    expect(await history()).toEqual(["running", "complete", "complete"]);
    await commitImport(host, await planImport(host, documents), undefined, later());
    expect(await history()).toEqual(["complete", "complete", "complete", "complete"]);
  });

  it("is not finished by the return report that it was going to replace, when nothing tells when that was printed", async () => {
    const [saved, corrected] = await Promise.all(["1.00%", "1.10%"].map(async (month) => {
      const document = await parseDocument("p.pdf", await performancePdf([["January 2030", "0", "100", "0", "100", "101", "1", month, "2.00%"]]));
      for (const s of document.sections) s.header.createdOn = null;
      return document;
    }));
    await commitImport(host, await planImport(host, [saved!]), undefined, later());
    await expect(commitImport(dyingHost(host, "import", true).host, await planImport(host, [...await reports(), corrected!]), undefined, later())).rejects.toThrow("PROFILE_LOCKED");
    await commitImport(host, await planImport(host, await reports()), undefined, later());
    expect(await history()).toEqual(["complete", "running", "complete"]);
  });

  it("says so when you linked one of its transfers to an activity of yours meanwhile", async () => {
    const documents = await reports();
    await expect(commitImport(dyingHost(host, "import", true).host, await planImport(host, documents), undefined, later())).rejects.toThrow("PROFILE_LOCKED");
    const leg = internal().find((r) => r.group && r.activityType === "TRANSFER_OUT")!;
    const mine = await host.accounts.create({ name: "Old broker", currency: "CAD", trackingMode: "TRANSACTIONS" });
    host.rows.push({ id: "own", accountId: mine.id, activityType: "TRANSFER_IN", date: leg.date, amount: leg.amount, currency: leg.currency, assetId: leg.assetId, group: leg.group } as never);
    delete host.rows.find((r) => r.group === leg.group && r !== leg && r.id !== "own")!.group;
    const { batch, verified } = await commitImport(host, await planImport(host, documents), undefined, later());
    expect(verified).toBe(false);
    expect(batch.problems).toEqual([`A transfer dated ${leg.date.slice(0, 10)} is linked to an activity that this import did not make. Choose "Unlink transfer" for them in Wealthfolio first`]);
    expect(host.rows.find((r) => r.id === "own")!.group).toBe(leg.group);
  });

  it("does not link a pair again that was unlinked by hand", async () => {
    await commitImport(host, await planImport(host, await reports()), undefined, later());
    const { group } = internal()[0]!;
    for (const leg of internal().filter((l) => l.group === group)) delete leg.group;
    const plan = await planImport(host, await withPositions());
    expect(plan.unfinished).toBe(0);
    await commitImport(host, plan, undefined, later());
    expect(internal().filter((l) => !l.group)).toHaveLength(2);
  });
});

describe("undo", () => {
  it("removes exactly one import, newest first", async () => {
    const [account1] = [await host.accounts.create({ name: "mine", accountNumber: "9ZZ1D", currency: "CAD", trackingMode: "TRANSACTIONS" })];
    host.rows.push({ id: "own", accountId: account1.id, activityType: "DEPOSIT", date: "2030-01-01T00:00:00+00:00", amount: "1" } as never);
    const first = (await commitImport(host, await planImport(host, await reports()), undefined, later())).batch;
    const second = (await commitImport(host, await planImport(host, await withPositions()), undefined, later())).batch;
    await expect(undoImport(host, first.id)).rejects.toThrow(/most recent/);
    await undoImport(host, second.id);
    expect(host.kv.has("report.position.2030-02-28")).toBe(false);
    await undoImport(host, first.id);
    expect(host.rows.map((r) => r.id)).toEqual(["own"]);
    expect((await listBatches(host)).map((b) => b.status)).toEqual(["undone", "undone"]);
  });

  it("links the transfers it puts back", async () => {
    await commitImport(host, await planImport(host, await reports()), undefined, later());
    const internal = () => host.rows.filter((r) => (r.metadata as any).addons["ndex-importer"].flow === "internal");
    // As if an earlier report had shown one transfer with other rows, so that this one replaces it.
    const { group } = internal()[0]!;
    for (const leg of internal().filter((l) => l.group === group)) {
      leg.metadata = structuredClone(leg.metadata);
      const { sources } = (leg.metadata as any).addons["ndex-importer"];
      sources.push({ ...sources[0], id: "gone" });
    }
    const plan = await planImport(host, await reports());
    expect([plan.toReplace.length, plan.toCreate.length]).toEqual([2, 2]);
    const { batch, verified } = await commitImport(host, plan, undefined, later());
    expect([verified, internal().filter((l) => !l.group).length]).toEqual([true, 0]);
    await undoImport(host, batch.id);
    expect([internal().length, internal().filter((l) => !l.group).length]).toEqual([6, 0]);
  });

  it("puts back every field of what the import replaced", async () => {
    await commitImport(host, await planImport(host, await reports()), undefined, later());
    const nameOf = (id?: string | null) => host.accountRows.find((a) => a.id === id)?.accountNumber;
    const fields = () => host.rows.map(({ id, group, isUserModified, ...r }) => ({ ...r, partner: group && nameOf(host.rows.find((x) => x.group === group && x.id !== id)?.accountId) }))
      .sort((a, b) => a.sourceRecordId!.localeCompare(b.sourceRecordId!));
    // As if NDEX had shown every one of them with other rows before.
    for (const r of host.rows) {
      r.metadata = structuredClone(r.metadata);
      const { sources } = (r.metadata as any).addons["ndex-importer"];
      sources.push({ ...sources[0], id: "gone" });
    }
    const before = fields();
    const { batch, verified } = await commitImport(host, await planImport(host, await reports()), undefined, later());
    expect([verified, batch.replaced]).toEqual([true, before.length]);
    expect(await undoImport(host, batch.id)).toMatchObject({ status: "undone", problems: [] });
    expect(fields()).toEqual(before);
  });

  it("mentions edits that it removed, and does not end while Wealthfolio keeps some activities", async () => {
    const { batch } = await commitImport(host, await planImport(host, await reports()), undefined, later());
    host.rows.find((r) => r.activityType === "INTEREST")!.amount = "9";
    const { saveMany } = host.activities;
    host.activities.saveMany = async (changes) => saveMany({ ...changes, deleteIds: changes.deleteIds!.slice(1) });
    await expect(undoImport(host, batch.id)).rejects.toThrow("1 activity could not be removed");
    expect((await listBatches(host))[0]!.status).toBe("undoing");
    host.activities.saveMany = saveMany;
    host.rows[0]!.comment = "Still here";
    host.rows[0]!.date = "2030-01-01T00:00:00+00:00";
    expect((await undoImport(host, batch.id)).problems).toEqual(["1 of the removed activities had been edited in Wealthfolio"]);
    expect(host.rows).toEqual([]);
  });

  it("can clean up after an import that was interrupted", async () => {
    host.failNextImport = true;
    await expect(commitImport(host, await planImport(host, await reports()), undefined, later())).rejects.toThrow("Connection lost");
    const [batch] = await listBatches(host);
    expect(batch).toMatchObject({ status: "failed", problems: ["Connection lost"] });
    await undoImport(host, batch!.id);
    expect((await readBatch(host, batch!.id))!.summary.status).toBe("undone");
  });
});
