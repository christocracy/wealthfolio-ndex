/** Reports that add to, repeat or contradict what an earlier import brought in. */
import { beforeEach, describe, expect, it } from "vitest";
import { parseDocument } from "../../src/ingestion/parse-document";
import type { ParsedDocument } from "../../src/ingestion/types";
import { listBatches } from "../../src/persistence/batches";
import { commitImport, planImport, undoImport } from "../../src/persistence/import-service";
import { readStatus } from "../../src/persistence/monthly-service";
import { savedReports } from "../../src/persistence/valuation-service";
import { FakeHost } from "../support/fake-host";
import { dyingHost } from "../support/cut-off";
import { activityPdf, performancePdf, positionPdf, type AccountSpec, type ActivitySpec, type PositionLine, type Row } from "../support/ndex-pdf";
import { account, activity, positions } from "../support/scenario";

let host: FakeHost;
let tick = 0;
beforeEach(() => { host = new FakeHost(); });
const save = async (documents: ParsedDocument[], through = host) =>
  commitImport(through, await planImport(host, documents), undefined, new Date(Date.UTC(2030, 2, 1, 0, 0, tick++)));
const blockers = async (documents: ParsedDocument[]) => (await planImport(host, documents)).blockers;
const report = async (accounts: AccountSpec[], over: Partial<ActivitySpec> = {}) => [await parseDocument("a.pdf", await activityPdf(activity({ accounts, ...over })))];
const cashOnly = (rows: Row[], over = {}) => report([account("9ZZ1D", "Cash-D", "CAD", rows)], over);
const january = { end: "January 31, 2030", closingDate: "2030/01/31" };
const march = { end: "March 31, 2030", closingDate: "2030/03/31" };
/** What 9ZZ1D shows for February alone. */
const second = (rows: Row[], opening: string) => report([account("9ZZ1D", "Cash-D", "CAD", rows, opening)], { start: "February 1, 2030", openingDate: "2030/01/31" });
const startsLater = (start: string, first: string) => `This report starts on ${start}. Export it again from ${first}, because NDEX can still change older activities`;
const saved = () => host.rows.map((r) => `${r.activityType} ${r.amount ?? r.quantity}`).sort();
const numberOf = (accountId: string) => host.accountRows.find((a) => a.id === accountId)!.accountNumber;
/** Both sides of every linked pair, by account number. */
const pairs = () => host.rows.filter((r) => r.group && r.activityType === "TRANSFER_OUT")
  .map((out) => `${numberOf(out.accountId)} to ${numberOf(host.rows.find((r) => r.group === out.group && r !== out)!.accountId)}`).sort();

const DAY = "2030/01/20";
const deposit: Row = [DAY, DAY, "", "EFT", "ETIN", "", "100.00"];
const buy: Row = [DAY, DAY, "ZCS", "BMO SHORT CORP BD", "BUY", "5", "-70.00"];
const cancelled: Row = [DAY, DAY, "ZCS", "BMO SHORT CORP BD", "CXLBUY", "-5", "70.00"];
const later: Row = ["2030/02/05", "2030/02/05", "", "EFT", "ETIN", "", "25.00"];
/** A second account, which some reports lack. */
const tfsa = account("9ZZ1N", "TFSA-N", "CAD", [[DAY, DAY, "", "CONTRIBUTION", "CONT", "", "50.00"]]);

describe("an older report that comes again", () => {
  /** What a preview says when a report is left out as a whole. */
  const leftOut = { activity: null, toCreate: [], toReplace: [], blockers: [], diagnostics: expect.arrayContaining([expect.objectContaining({ severity: "info", code: "OLDER_REPORT" })]) };

  it("does not bring back what a newer one corrected, but the reports that come with it still count", async () => {
    // January is cut off before its return report is saved, so only January's own reports can finish it.
    const old = [...await cashOnly([deposit, buy], january),
      await parseDocument("p.pdf", await performancePdf([["January 2030", "0", "100", "0", "100", "101", "1", "1.00%", "2.00%"]]))];
    await expect(save(old, dyingHost(host, "import", true).host)).rejects.toThrow("PROFILE_LOCKED");
    await save(await cashOnly([deposit, buy, cancelled, later]));
    expect((await listBatches(host)).map((b) => b.status)).toEqual(["running", "complete"]);
    expect(await planImport(host, old)).toMatchObject({ ...leftOut, finishes: 1, snapshots: [{ kind: "performance" }] });
    await save(old);
    expect(saved()).toEqual(["DEPOSIT 100", "DEPOSIT 25"]);
    expect((await listBatches(host)).map((b) => [b.status, b.periodStart])).toEqual([["complete", "2030-01-01"], ["complete", "2030-01-01"], ["complete", null]]);
    // Leaving it out does not make January the last month covered.
    expect((await savedReports(host)).coveredTo).toBe("2030-02-28");
  });

  it("is left out too when it covers days that no import did, as long as it adds nothing there", async () => {
    const usd = (rows: Row[], over = {}) => report([account("9ZZ1F", "Cash USD-F", "USD", rows)], over);
    const dividend: Row = ["2030/01/31", "2030/01/31", "XLB", "MATERIALS SEL SEC SPDR", "DIVFI", "", "20.00"];
    const tax: Row = ["2030/01/31", "2030/01/31", "XLB", "MATERIALS SEL SEC SPDR FED TAX WITHHELD", "DIVWT", "", "-3.00"];
    const old = await usd([dividend]);
    old[0]!.sections[0]!.header.createdOn = "2030-01-31T09:00:00";
    await save(await usd([dividend, tax], january));
    expect(saved()).toEqual(["DIVIDEND 17"]);
    expect(await planImport(host, old)).toMatchObject(leftOut);
  });

  it("stops when only a part of it is outdated", async () => {
    const other = account("9ZZ1N", "TFSA-N", "CAD", [[DAY, DAY, "", "CONTRIBUTION", "CONT", "", "50.00"]]);
    const whole = await report([account("9ZZ1D", "Cash-D", "CAD", [deposit, later]), other]);
    // One account alone was exported later, and no longer shows a deposit. The older report still adds the other account.
    await save(await cashOnly([deposit]));
    expect(await blockers(whole)).toEqual([expect.stringMatching(/^Some of these activities are missing or different in a newer report .* Export one report from NDEX that covers both periods/)]);
  });

  it.each(["finished", "was cut off"])("is the one that ends earlier, even if NDEX printed that one last, when its import %s", async (end) => {
    const [shorter, longer] = [await cashOnly([deposit, buy], january), await cashOnly([deposit, buy, cancelled, later])];
    shorter[0]!.sections[0]!.header.createdOn = "2030-03-02T09:00:00";
    longer[0]!.sections[0]!.header.createdOn = "2030-03-01T09:00:00";
    if (end === "finished") await save(shorter);
    else await expect(save(shorter, dyingHost(host, "import", false).host)).rejects.toThrow("PROFILE_LOCKED");
    expect((await save(longer)).batch).toMatchObject({ status: "complete", problems: [] });
    expect(saved()).toEqual(["DEPOSIT 100", "DEPOSIT 25"]);
    expect((await listBatches(host)).map((b) => b.status)).toEqual(["complete", "complete"]);
    expect(await planImport(host, shorter)).toMatchObject(leftOut);
  });

  it("is the one that NDEX printed first, when it printed that one before its last day", async () => {
    const [early, corrected] = [await cashOnly([deposit, buy]), await cashOnly([deposit, buy, cancelled], january)];
    early[0]!.sections[0]!.header.createdOn = "2030-01-25T09:00:00";
    await save(early);
    expect((await save(corrected)).verified).toBe(true);
    expect(saved()).toEqual(["DEPOSIT 100"]);
    expect(await planImport(host, early)).toMatchObject(leftOut);
  });

  it.each([
    ["cancelled a purchase", [buy], [cancelled]],
    ["cancelled a purchase and booked it again", [buy], [cancelled, [DAY, DAY, "ZCS", "BMO SHORT CORP BD", "BUY", "5", "-69.50"]]],
    ["added a purchase", [buy], [["2030/01/30", "2030/01/31", "ZCS", "BMO SHORT CORP BD", "BUY", "1", "-14.00"]]],
    ["withheld tax", [[DAY, DAY, "XLB", "MATERIALS SEL SEC SPDR", "DIVFI", "", "20.00"]], [[DAY, DAY, "XLB", "MATERIALS SEL SEC SPDR FED TAX WITHHELD", "DIVWT", "", "-3.00"]]],
  ] as [string, Row[], Row[]][])("is left out when it was exported again after February was imported, in which NDEX %s under an old date", async (_, entered, late) => {
    await save(await cashOnly([deposit, ...entered, ...late]));
    const before = saved();
    // It goes by the day NDEX entered a booking, so a report that ends in January never shows these.
    const again = await cashOnly([deposit, ...entered], january);
    expect(await planImport(host, again)).toMatchObject(leftOut);
    expect(saved()).toEqual(before);
  });

  /** A trade made on one day that settles on another, and what cancels it. */
  const trade = (made: string, settles: string): Row[] => [[made, settles, "ZCS", "BMO SHORT CORP BD", "BUY", "5", "-70.00"], [made, settles, "ZCS", "BMO SHORT CORP BD", "CXLBUY", "-5", "70.00"]];

  it.each([["cancelled", true], ["no longer shows", false]] as const)("does not bring back a trade that a newer one %s, although it settles after both end", async (_, shown) => {
    const [made, undone] = trade("2030/02/28", "2030/03/01");
    const old = await report([account("9ZZ1D", "Cash-D", "CAD", [deposit, made!]), tfsa]);
    await save(await cashOnly([deposit, ...(shown ? [made!, undone!] : [])]));
    expect(await blockers(old)).toEqual([expect.stringMatching(/^Some of these activities are missing or different in a newer report .* Export one report from NDEX that covers both periods and all accounts, and import that one instead$/)]);
  });

  it("still adds the account that only it lists, although it lacks a purchase that settled later and was split before", async () => {
    // Here NDEX goes by the settlement date.
    const made: Row = ["2030/01/24", "2030/02/01", "ZCS", "BMO SHORT CORP BD", "BUY", "1", "-10.00"];
    const split: Row = ["2030/01/25", "2030/01/25", "ZCS", "BMO SHORT CORP BD", "SPLIT", "6", "0.00"];
    const old = await report([account("9ZZ1D", "Cash-D", "CAD", [deposit, buy, split]), tfsa], january);
    await save(await cashOnly([deposit, buy, made, split]));
    expect(await planImport(host, old)).toMatchObject({ blockers: [], toReplace: [], toCreate: [{ accountId: "9ZZ1N" }] });
    expect((await save(old)).verified).toBe(true);
  });

  it("does not bring back a trade that it shows only because it settled in its first days", async () => {
    // It was printed long before its last day, so the newer one covers less but knows more.
    const old = await cashOnly([deposit, trade("2029/12/31", "2030/01/02")[0]!], march);
    old[0]!.sections[0]!.header.createdOn = "2030-02-10T09:00:00";
    await save(await cashOnly([deposit]));
    expect(await planImport(host, old)).toMatchObject(leftOut);
  });

  it.each([
    ["NDEX added a purchase that it had left out", "2030/01/22", [["5"], ["5", "1"]]],
    ["a purchase made before it settled only in the next month", "2030/02/01", [["6"], ["6"]]],
  ] as const)("corrects the ratio of a split when %s", async (_, settles, [first, all]) => {
    const split = (units: string): Row => ["2030/01/25", "2030/01/25", "ZCS", "BMO SHORT CORP BD", "SPLIT", units, "0.00"];
    await save(await cashOnly([deposit, buy, ...first.map(split)], january));
    expect((await save(await cashOnly([deposit, buy, ["2030/01/22", settles, "ZCS", "BMO SHORT CORP BD", "BUY", "1", "-10.00"], ...all.map(split)]))).verified).toBe(true);
    expect(saved()).toEqual(["BUY 10", "BUY 70", "DEPOSIT 100", "SPLIT 2"]);
  });

  it.each([["31", "15"], ["300", "-200"], ["7", "2"]])("does not take a split of %s units, whose ratio has no end, for one that you edited", async (units, added) => {
    const documents = await cashOnly([deposit, [DAY, DAY, "ZCS", "BMO SHORT CORP BD", "BUY", units, "-70.00"], ["2030/01/25", "2030/01/25", "ZCS", "BMO SHORT CORP BD", "SPLIT", added, "0.00"]]);
    expect((await save(documents)).batch.problems).toEqual([]);
    const { toCreate, toReplace, blockers: none, diagnostics } = await planImport(host, documents);
    expect([toCreate, toReplace, none, diagnostics.filter((d) => d.code === "EDITED")]).toEqual([[], [], [], []]);
  });

  it("gives a split its ratio although NDEX counts units that it shows only once they settle", async () => {
    const made: Row = ["2030/01/24", "2030/02/01", "ZCS", "BMO SHORT CORP BD", "BUY", "1", "-10.00"];
    const split: Row = ["2030/01/25", "2030/01/25", "ZCS", "BMO SHORT CORP BD", "SPLIT", "6", "0.00"];
    await save(await cashOnly([deposit, buy, split], january));
    expect((await save(await cashOnly([deposit, buy, made, split, ["2030/02/05", "2030/02/05", "ZCS", "BMO SHORT CORP BD", "BUY", "2", "-15.00"]]))).verified).toBe(true);
    expect(saved()).toEqual(["BUY 10", "BUY 15", "BUY 70", "DEPOSIT 100", "SPLIT 2"]);
    // January printed once more still lacks the first of the two purchases, but it was imported.
    expect(await planImport(host, await cashOnly([deposit, buy, split], january))).toMatchObject({ toCreate: [], toReplace: [], blockers: [] });
  });

  it("still counts for a trade that settles after the newer one ends", async () => {
    const [made, undone] = trade("2030/01/31", "2030/02/01");
    const [first, corrected, only] = [await cashOnly([deposit, made!]), await cashOnly([deposit, made!, undone!]), await cashOnly([deposit], january)];
    // Nothing tells whether January leaves it out because it settles in February.
    for (const [documents, end] of [[only, ["DEPOSIT 100"]], [first, ["BUY 70", "DEPOSIT 100"]], [corrected, ["DEPOSIT 100"]]] as const) {
      expect((await save(documents)).verified).toBe(true);
      expect(saved()).toEqual(end);
    }
  });

  /** Units that arrive on one day and settle in the next month. Only the report that shows them tells by which of the two days NDEX goes. */
  const arrives = (day: string, settles: string): Row => [day, settles, "ZCS", "BMO SHORT CORP BD", "TFR-IN", "10", "0.00"];
  const [over, other, early] = [arrives("2030/01/31", "2030/02/01"), arrives("2030/01/30", "2030/02/04"), arrives("2029/12/31", "2030/01/02")];
  const [first, both] = [(rows: Row[]) => cashOnly([deposit, ...rows], january), (rows: Row[]) => cashOnly([deposit, ...rows])];
  it.each([
    ["January, which showed them", [first([over])], first([]), true],
    ["February, which showed them", [first([]), both([over])], both([]), true],
    ["January, when a report of both months showed them, which NDEX may have entered in February", [both([over, other])], first([other]), false],
    ["January, when NDEX went by either day", [first([early, over])], first([early]), false],
  ] as const)("notices units that NDEX took back when it prints %s, once more", async (_, before, again, stops) => {
    for (const documents of before) await save(await documents);
    const last = await again;
    last[0]!.sections[0]!.header.createdOn = "2030-04-01T09:00:00";
    expect(await blockers(last)).toEqual(stops ? [expect.stringMatching(/^This report lacks activities that were imported earlier: 9ZZ1D 2030-01-31 transfer in 10 ZCS\. Export it again, with its end on "Current Date"\. If they are still missing, NDEX took them back: delete them in Wealthfolio, then drop the report in again$/)] : []);
    if (stops) host.rows.splice(host.rows.findIndex((r) => r.date.startsWith("2030-01-31")), 1);
    expect((await save(last)).verified).toBe(true);
  });

  it("asks for a later day when it lacks a purchase of the last day, and nothing tells whether NDEX took that back", async () => {
    // One reaches over the first day and two over the last, so NDEX can go by either date.
    const buys = ([["2029/12/31", "2030/01/02", "3"], ["2030/02/28", "2030/03/01", "2"], ["2030/02/28", "2030/03/01", "1"]] as const)
      .map(([made, settles, units]): Row => [made, settles, "ZCS", "BMO SHORT CORP BD", "BUY", units, `-${Number(units) * 10}.00`]);
    await save(await cashOnly([deposit, ...buys]));
    const without = [deposit, ...buys.slice(0, 2)];
    expect(await blockers(await cashOnly(without))).toEqual(["Wealthfolio would not match NDEX after this import: 9ZZ1D has cash of 40 instead of 50.00. Export all of these reports again, up to a later day"]);
    expect(await blockers(await cashOnly(without, march))).toEqual([expect.stringMatching(/^This report lacks activities that were imported earlier: 9ZZ1D 2030-02-28 buy 1 ZCS\./)]);
  });

  it("does not ask to undo the newer one because of an activity that only that one shows", async () => {
    const old = await cashOnly([deposit]);
    old[0]!.sections[0]!.header.createdOn = "2030-01-25T09:00:00";
    await save(await cashOnly([deposit, ["2030/01/21", "2030/01/21", "", "EFT", "ETIN", "", "25.00"]], january));
    expect(await planImport(host, old)).toMatchObject(leftOut);
  });

  const waits = expect.stringMatching(/^Some of these activities are missing or different in a newer report whose import is not finished\. Finish it with that report, or undo it/);

  it.each([["before", false], ["after", true]])("waits for a newer one whose import was cut off %s it took a purchase out", async (_, lost) => {
    const [old, corrected] = [await cashOnly([deposit, buy]), await cashOnly([deposit, buy, cancelled])];
    await save(old);
    await expect(save(corrected, dyingHost(host, "saveMany", lost).host)).rejects.toThrow("PROFILE_LOCKED");
    expect(await planImport(host, old)).toMatchObject({ finishes: 0, blockers: lost ? [waits] : [] });
    expect((await save(corrected)).verified).toBe(true);
    expect([saved(), (await listBatches(host)).map((b) => b.status)]).toEqual([["DEPOSIT 100"], ["complete", "complete", "complete"]]);
  });

  it("does not ask to delete what a longer one brought in whose import was cut off, even if NDEX printed that one first", async () => {
    const entered: Row = ["2030/01/25", "2030/01/25", "", "EFT", "ETIN", "", "77.00"];
    const [shorter, longer] = [await cashOnly([deposit], january), await cashOnly([deposit, entered, later])];
    shorter[0]!.sections[0]!.header.createdOn = "2030-03-02T09:00:00";
    longer[0]!.sections[0]!.header.createdOn = "2030-03-01T09:00:00";
    await expect(save(longer, dyingHost(host, "import", true).host)).rejects.toThrow("PROFILE_LOCKED");
    // NDEX entered it in February, so a report that ends in January never shows it.
    expect(await blockers(shorter)).toEqual([waits]);
    expect((await save(longer)).verified).toBe(true);
    expect(saved()).toEqual(["DEPOSIT 100", "DEPOSIT 25", "DEPOSIT 77"]);
  });

  it("does not disappear while its own import is open, because one report with all its accounts can finish that", async () => {
    const other = account("9ZZ1N", "TFSA-N", "CAD", [[DAY, DAY, "", "CONTRIBUTION", "CONT", "", "50.00"]]);
    const old = await report([account("9ZZ1D", "Cash-D", "CAD", [deposit, buy]), other], january);
    await expect(save(old, dyingHost(host, "import", true).host)).rejects.toThrow("PROFILE_LOCKED");
    await save(await cashOnly([deposit, buy, cancelled]));
    expect(await blockers(old)).toEqual([expect.stringMatching(/^Some of these activities are missing or different in a newer report .* Export one report from NDEX that covers both periods/)]);
    await save(await report([account("9ZZ1D", "Cash-D", "CAD", [deposit, buy, cancelled, later]), other]));
    expect((await listBatches(host)).map((b) => b.status)).toEqual(["complete", "complete", "complete"]);
  });

  it("stops when nothing tells which of two reports from one day is newer", async () => {
    const [one, other] = [await cashOnly([deposit, buy]), await cashOnly([deposit, buy, cancelled])];
    for (const [d] of [one, other]) d!.sections[0]!.header.createdOn = "2030-03-01";
    await save(one);
    expect(await blockers(other)).toEqual([expect.stringMatching(/^Some of these activities differ from another report, and nothing shows which of the two NDEX printed last/)]);
    other[0]!.sections[0]!.header.createdOn = "2030-03-02T09:00:00";
    expect((await save(other)).verified).toBe(true);
  });

  it("stops when it changes an activity that you edited, until you delete that one", async () => {
    await save(await cashOnly([deposit, buy], january));
    const bought = host.rows.find((r) => r.activityType === "BUY")!;
    const both = await cashOnly([deposit, buy, cancelled]);
    bought.unitPrice = "13";
    expect(await blockers(both)).toEqual([expect.stringMatching(/^This report changes activities that you edited .* Take your edit back, or delete them there, then drop this report in again: 9ZZ1D 2030-01-20 buy 5 ZCS \(price per unit was 14, is now 13\)$/)]);
    host.rows.splice(host.rows.indexOf(bought), 1);
    expect((await save(both)).verified).toBe(true);
  });

  it("has to start on the first day, because NDEX can cancel a trade a month later under its old dates", async () => {
    const booked = (code: string, units: string, cash: string): Row => ["2030/01/31", "2030/02/01", "ZCS", "BMO SHORT CORP BD", code, units, cash];
    const made = booked("BUY", "2", "-28.00");
    await save(await cashOnly([deposit, buy, made], january));
    // It should have been a sale. NDEX lists both corrections in February, and the trade itself stays in January.
    const corrected = [booked("CXLBUY", "-2", "28.00"), booked("SELL", "-2", "28.00"), later];
    expect(await planImport(host, await second(corrected, "2.00"))).toMatchObject({ blockers: [startsLater("2030-02-01", "2030-01-01")], diagnostics: [] });
    // That is what the add-on asks for too.
    expect((await readStatus(host, "2030-03-02")).reports[0]).toEqual({ report: "activity", from: "2030-01-01", to: "2030-02-28", have: false });
    expect((await save(await cashOnly([deposit, buy, made, ...corrected]))).batch).toMatchObject({ replaced: 1, problems: [] });
    expect(saved()).toEqual(["BUY 70", "DEPOSIT 100", "DEPOSIT 25", "SELL 28"]);
  });

  it("has to start earlier once one did, until you undo that one", async () => {
    const december: Row = ["2029/12/10", "2029/12/10", "", "EFT", "ETIN", "", "500.00"];
    await save(await cashOnly([deposit], january));
    const { batch } = await save(await cashOnly([december, deposit], { start: "December 1, 2029", openingDate: "2029/11/30" }));
    const due = async () => (await readStatus(host, "2030-04-02")).reports[0];
    expect(await due()).toEqual({ report: "activity", from: "2029-12-01", to: "2030-03-29", have: false });
    const next = await cashOnly([deposit, later], march);
    expect(await blockers(next)).toEqual([startsLater("2030-01-01", "2029-12-01")]);
    await undoImport(host, batch.id);
    expect([await blockers(next), (await due())!.from]).toEqual([[], "2030-01-01"]);
  });

  it("has to start on the day the accounts were opened when reinstalling the add-on lost its records", async () => {
    // NDEX entered the first one after that day, under an earlier date.
    const whole = await cashOnly([["2029/12/28", "2029/12/31", "", "EFT", "ETIN", "", "500.00"], deposit, later]);
    await save(whole);
    host.kv.clear();
    expect(await blockers(await second([later], "600.00"))).toEqual([startsLater("2030-02-01", "the day your accounts were opened, for the whole household")]);
    expect(await planImport(host, whole)).toMatchObject({ blockers: [], toCreate: [], alreadyPresent: 3 });
  });

  it("has to start there then too when it shows only a part of an earlier activity", async () => {
    // NDEX can enter the tax on a dividend in the month after.
    const [paid, taxed]: Row[] = [[DAY, DAY, "XLB", "MATERIALS SEL SEC SPDR", "DIVFI", "", "20.00"], [DAY, DAY, "XLB", "MATERIALS SEL SEC SPDR FED TAX WITHHELD", "DIVWT", "", "-3.00"]];
    await save(await report([account("9ZZ1F", "Cash USD-F", "USD", [paid!, taxed!])]));
    host.kv.clear();
    expect(await blockers(await report([account("9ZZ1F", "Cash USD-F", "USD", [taxed!], "20.00")], { start: "February 1, 2030", openingDate: "2030/01/31" })))
      .toEqual([startsLater("2030-02-01", "the day your accounts were opened, for the whole household")]);
  });

  it("does not count money twice that NDEX booked on its first day under an earlier date", async () => {
    const early: Row = ["2029/12/28", "2029/12/31", "", "EFT", "ETIN", "", "500.00"];
    await save(await cashOnly([early, deposit], january));
    expect((await save(await cashOnly([early, deposit, later]))).verified).toBe(true);
    expect(saved()).toEqual(["DEPOSIT 100", "DEPOSIT 25", "DEPOSIT 500"]);
  });

  it("restores an activity that was deleted by hand", async () => {
    await save(await cashOnly([deposit, buy]));
    host.rows = host.rows.filter((r) => r.activityType !== "BUY");
    expect((await save(await cashOnly([deposit, buy]))).verified).toBe(true);
    expect(saved()).toEqual(["BUY 70", "DEPOSIT 100"]);
  });
});

describe("a report with shortened account numbers", () => {
  const SHORTENED = 'This report shows only the end of each account number. Untick "Display confidential client/account Ids" on NDEX\'s report page, then export all of these reports again';
  const two = (numberOf = (id: string) => id, household = "9ZZ-100") =>
    report([account(numberOf("9ZZ1D"), "Cash-D", "CAD", [deposit]), { ...tfsa, id: numberOf("9ZZ1N") }], { household });
  const refused = { blockers: [SHORTENED], accounts: [], toCreate: [], toReplace: [], diagnostics: [] };

  // NDEX says that it shows the last three digits, but not how it marks the others.
  it.each(["", "X", "xxxx", "XXXXXXXXXX", "**", "\u2022\u2022", "...", "--", "XX ", "  "])("is refused with %j in front of them, the first time and later", async (mark) => {
    const shortened = await two((id) => mark + id.slice(-3), `${mark}100`);
    expect(await planImport(host, shortened)).toMatchObject(refused);
    await save(await two());
    expect(await planImport(host, shortened)).toMatchObject(refused);
    expect((await save(await two())).verified).toBe(true);
    expect([host.accountRows.length, saved()]).toEqual([2, ["DEPOSIT 100", "DEPOSIT 50"]]);
  });

  it("is refused with nothing else to read, such as rows whose long numbers run into the next column", async () => {
    const shortened = await two((id) => `XX${id.slice(-3)}`);
    shortened[0]!.diagnostics.push({ severity: "error", code: "UNPARSED_TEXT", message: "Text on this page was not recognized" });
    expect(await planImport(host, shortened)).toMatchObject(refused);
  });

  it.each([["9ZZ1D", "**Z1D"], ["XXZ1D", "9ZZ1D"]])("is refused too when its rows say %s and their heading says %s", async (id, heading) => {
    await expect(report([{ ...account(id, "Cash-D", "CAD", [deposit]), heading }])).rejects.toThrow(`could not be read: ${SHORTENED}`);
  });

  it("is recognized by the accounts it should have, whatever is in front of them, also after the add-on was reinstalled", async () => {
    await save(await two());
    const shortened = await two((id) => `00${id.slice(-3)}`);
    expect(await planImport(host, shortened)).toMatchObject(refused);
    host.kv.clear();
    expect(await planImport(host, shortened)).toMatchObject(refused);
  });

  it("is not one that shortens only the household's number, which no figure depends on", async () => {
    const held = await parseDocument("h.pdf", await positionPdf("March 1, 2030", "1.4000", positions()));
    held.sections[0]!.header.householdId = "**100";
    expect(await planImport(host, [...await two(), held])).toMatchObject({ blockers: [], snapshots: [{ kind: "position" }] });
  });

  it("is not one with a new account, even if that ends like another", async () => {
    await save(await two());
    for (const ids of [["9ZZ1D", "8YY1D"], ["8YY1P"]])
      expect((await planImport(host, await report(ids.map((id) => account(id, "Cash-D", "CAD", id === "8YY1P" ? [] : [deposit]))))).blockers).toEqual([]);
  });
});

describe("an activity that was changed in Wealthfolio", () => {
  it.each([
    ["units", { quantity: "50" }, "50 units", "buy 50 ZCS (units was 5, is now 50)"],
    ["security", { assetSymbol: "VFV", assetId: "VFV|CAD" }, "0 units", "buy 5 VFV (security was ZCS, is now VFV)"],
  ])("stops the next import until its old %s are back", async (_, edit, has, named) => {
    await save(await cashOnly([deposit, buy], january));
    const bought = host.rows.find((r) => r.activityType === "BUY")!;
    const [before, next] = [{ ...bought }, await cashOnly([deposit, buy, later])];
    Object.assign(bought, edit);
    expect(await blockers(next)).toEqual([`Wealthfolio would not match NDEX after this import: 9ZZ1D has ${has} of ZCS (Canada) instead of 5. You edited activities in Wealthfolio, which can cause this: 9ZZ1D 2030-01-20 ${named}`]);
    Object.assign(bought, before);
    expect(await blockers(next)).toEqual([]);
  });

  it.each([
    ["its type", { activityType: "TRANSFER_IN" }, "type was buy, is now transfer in"],
    ["its date", { date: "2030-01-21T00:00:00+00:00" }, "date was 2030-01-20, is now 2030-01-21"],
    ["its price", { unitPrice: "15" }, "price per unit was 14, is now 15"],
    ["nothing, when Wealthfolio only rounded its price", { unitPrice: "14.00001" }, null],
  ])("is named with %s", async (_, edit, words) => {
    const documents = await cashOnly([deposit, buy]);
    await save(documents);
    Object.assign(host.rows.find((r) => r.activityType === "BUY")!, edit);
    const named = (await planImport(host, documents)).diagnostics.filter((d) => d.code === "EDITED").map((d) => d.message);
    expect(named).toEqual(words ? [expect.stringContaining(`was edited in Wealthfolio: ${words}. Your edit is kept`)] : []);
  });

  it("is blamed for a wrong balance only when it can have caused it", async () => {
    const documents = await cashOnly([deposit, buy]);
    await save(documents);
    host.rows.find((r) => r.activityType === "BUY")!.unitPrice = "15";
    host.rows.find((r) => r.activityType === "DEPOSIT")!.amount = "101";
    expect(await blockers(documents)).toEqual([expect.stringMatching(/ 9ZZ1D has cash of 31 instead of 30\.00\. You edited .* can cause this: 9ZZ1D 2030-01-20 deposit 101 \(amount was 100, is now 101\)$/)]);
  });

  it("is not a consolidation, whose units Wealthfolio stores without their sign", async () => {
    const documents = await cashOnly([deposit, buy, ["2030/01/25", "2030/01/25", "ZCS", "BMO SHORT CORP BD", "SPLIT", "-4", "0.00"]]);
    expect((await save(documents)).verified).toBe(true);
    expect(await planImport(host, documents)).toMatchObject({ toCreate: [], toReplace: [], blockers: [], diagnostics: [] });
  });
});

const DELETE_XLB = "Delete all activities of XLB in Wealthfolio, then import one activity report that covers them, together with the position report";
describe("a security that no booking explains", () => {
  const line = (kind: PositionLine["kind"], description: string, rest: Partial<PositionLine> = {}): PositionLine => ({ kind, description, book: "700.00", market: "700.00", gain: "0.00", income: "0.00", ...rest });
  const holds = async () => parseDocument("h.pdf", await positionPdf("February 28, 2030", "1.4000", [line("class", "Stocks"),
    line("position", "MATERIALS SEL SEC SPDR", { symbol: "XLB", quantity: "10", costCurrency: "USD", cost: "50.0000", priceCurrency: "USD", price: "50.00" }), line("total", "Totals (Including Cash Balance)")]));
  const arrives: Row = [DAY, DAY, "XLB", "MATERIALS SEL SEC SPDR", "TFR-IN", "10", "0.00"];
  const plan = (rows: Row[], over = {}) => report([account("9ZZ1M", "RRSP-M", "CAD", rows)], over);

  it("is listed where the position report has it, and the advice helps when an earlier import guessed wrong", async () => {
    await save(await plan([arrives], january));
    const both = [...await plan([arrives]), await holds()];
    expect(await blockers(both)).toEqual([`Balances or units do not reconcile with the reports. An earlier import took XLB for the listing in the other country. ${DELETE_XLB}`]);
    host.rows = [];
    expect((await save(both)).verified).toBe(true);
    expect(host.rows.map((r) => r.assetId)).toEqual(["XLB|USD"]);
  });

  it("is not listed where a position report of another day has it, because it can be sold by then", async () => {
    const { toCreate, blockers: stops, diagnostics } = await planImport(host, [...await plan([arrives], january), await holds()]);
    expect([toCreate.map((a) => a.security), stops]).toEqual([[{ symbol: "XLB", venue: "CA" }], []]);
    expect(diagnostics.find((d) => d.code === "SECURITY_ASSUMED")!.message).toMatch(/It is assumed to be Canadian\. The position report for the same day can tell/);
  });

  const leaves: Row = ["2030/03/05", "2030/03/05", "XLB", "MATERIALS SEL SEC SPDR", "TFROUT", "-10", "0.00"];
  it("stays listed where NDEX had it, although you gave it another ticker in Wealthfolio", async () => {
    await save([...await plan([arrives]), await holds()]);
    await save(await plan([arrives, leaves], march));
    for (const r of host.rows) Object.assign(r, { assetSymbol: "VFV", assetId: "VFV|USD" });
    const back: Row = ["2030/04/05", "2030/04/05", "XLB", "MATERIALS SEL SEC SPDR", "TFR-IN", "10", "0.00"];
    expect(await planImport(host, await plan([arrives, leaves, back], { end: "April 30, 2030", closingDate: "2030/04/30" }))).toMatchObject({ blockers: [], toCreate: [{ security: { symbol: "XLB", venue: "US" } }] });
  });

  it("stays listed where earlier imports put it, also after the add-on was reinstalled", async () => {
    await save([...await plan([arrives]), await holds()]);
    host.kv.clear();
    expect(await planImport(host, await plan([arrives, leaves], march))).toMatchObject({ blockers: [], toCreate: [{ security: { symbol: "XLB", venue: "US" } }] });
  });
});

describe("an account that was changed in Wealthfolio", () => {
  const shut = account("9ZZ1N", "TFSA-N", "CAD", [[DAY, DAY, "", "CONTRIBUTION", "CONT", "", "100.00"], ["2030/01/25", "2030/01/25", "", "AS REQUESTED", "EFT", "", "-100.00"]]);
  const two = () => report([account("9ZZ1D", "Cash-D", "CAD", [deposit]), shut]);
  const tfsa = () => host.accountRows.find((a) => a.name.includes("9ZZ1N"))!;

  it("is not imported or undone while it is archived", async () => {
    const { batch } = await save(await two());
    tfsa().isArchived = true;
    expect(await blockers(await two())).toEqual([expect.stringMatching(/^NDEX account 9ZZ1N is archived or deleted .* hide it instead/)]);
    await expect(undoImport(host, batch.id)).rejects.toThrow("Restore it in Wealthfolio's settings first");
    expect([host.accountRows.length, host.rows.length, (await listBatches(host))[0]!.status]).toEqual([2, 3, "complete"]);
    tfsa().isArchived = false;
    expect(await blockers(await two())).toEqual([]);
    expect((await undoImport(host, batch.id)).problems).toEqual([]);
    expect(host.rows).toEqual([]);
  });

  it("is not created a second time when it is archived and the add-on was reinstalled", async () => {
    await save(await two());
    tfsa().isArchived = true;
    host.kv.clear();
    // Also when nothing is booked, but it still holds cash.
    for (const documents of [await two(), await report([account("9ZZ1D", "Cash-D", "CAD", [deposit]), account("9ZZ1N", "TFSA-N", "CAD", [], "5.00")])])
      expect(await blockers(documents)).toEqual(["TFSA CAD 9ZZ1N: An archived Wealthfolio account has this number. If this add-on filled it, restore it in Wealthfolio's settings and hide it instead. Otherwise give it another number"]);
  });

  it("is the open one when an archived one has the same number", async () => {
    const [old, open] = [await host.accounts.create({ name: "Old broker", currency: "CAD", accountNumber: "9ZZ1D" }), await host.accounts.create({ name: "Cash", currency: "CAD", accountNumber: "9ZZ1D" })];
    old.isArchived = true;
    const { blockers: stops, accounts } = await planImport(host, await cashOnly([deposit]));
    expect([stops, accounts.map((a) => a.existing?.id)]).toEqual([[], [open.id]]);
  });

  it.each([["archived", false], ["archived before a reinstall", true], ["deleted", false]])("does not matter when it was %s without any activity", async (how, lost) => {
    const documents = () => report([account("9ZZ1D", "Cash-D", "CAD", [deposit]), account("9ZZ1N", "TFSA-N", "CAD", [])]);
    await save(await documents());
    if (how === "deleted") host.accountRows = host.accountRows.filter((a) => a !== tfsa());
    else tfsa().isArchived = true;
    if (lost) host.kv.clear();
    expect((await save(await documents())).verified).toBe(true);
    expect(host.accountRows.map((a) => a.accountNumber)).toEqual(["9ZZ1D", "9ZZ1N"]);
  });

  it("is the one with its number after a reinstall, not one that an activity was moved to", async () => {
    const mine = await host.accounts.create({ name: "Old broker", currency: "CAD", trackingMode: "TRANSACTIONS" });
    await save(await two());
    host.rows.find((r) => r.activityType === "DEPOSIT" && r.accountId === tfsa().id)!.accountId = mine.id;
    host.kv.clear();
    expect(await blockers(await two())).toEqual([expect.stringMatching(/moved to another account .* Move them back first: 9ZZ1N 2030-01-20 deposit 100$/)]);
  });

  it.each([["recorded", false], ["lost with the add-on", true]])("is recognized after its number was changed, when its import is %s", async (_, lost) => {
    await save(await two());
    if (lost) host.kv.clear();
    const [cash, plan] = [host.accountRows[0]!, host.accountRows[1]!];
    plan.accountNumber = "TFSA";
    const again = await planImport(host, await two());
    expect(again).toMatchObject({ blockers: [], toCreate: [], alreadyPresent: 3 });
    expect(again.accounts.map((a) => a.existing?.id)).toEqual([cash.id, plan.id]);
  });

  it("keeps the name and group you give it, such as those of a company", async () => {
    await save(await cashOnly([deposit], january));
    Object.assign(host.accountRows[0]!, { name: "Company", group: "1234-5678 Quebec Inc" });
    const before = JSON.stringify(host.accountRows);
    expect((await save(await cashOnly([deposit, later]))).verified).toBe(true);
    expect([JSON.stringify(host.accountRows), saved()]).toEqual([before, ["DEPOSIT 100", "DEPOSIT 25"]]);
  });

  it("is recognized when it is still empty, or when another account has its number now", async () => {
    await save(await report([account("9ZZ1D", "Cash-D", "CAD", [deposit]), account("9ZZ1N", "TFSA-N", "CAD", [])]));
    const [cash, empty] = [host.accountRows[0]!, host.accountRows[1]!];
    [cash.accountNumber, empty.accountNumber] = ["9ZZ1N", "9ZZ1D"];
    expect((await save(await two())).verified).toBe(true);
    expect(host.rows.map((r) => r.accountId)).toEqual([cash.id, empty.id, empty.id]);
    // A new account must not take over one that has its number now.
    cash.accountNumber = "9ZZ1F";
    const other = await planImport(host, await report([account("9ZZ1D", "Cash-D", "CAD", [deposit]), account("9ZZ1F", "Cash-F", "CAD", [])]));
    expect(other.accounts.map((a) => a.existing?.id)).toEqual([cash.id, undefined]);
  });

  it("stops an import while some of its activities are in another account, and names them", async () => {
    await save(await two());
    const mine = await host.accounts.create({ name: "Old broker", currency: "CAD", trackingMode: "TRANSACTIONS" });
    const moved = host.rows.find((r) => r.activityType === "DEPOSIT" && r.accountId === tfsa().id)!;
    moved.accountId = mine.id;
    // Also when the report has nothing on that account.
    for (const documents of [await two(), await cashOnly([deposit])])
      expect(await blockers(documents)).toEqual([expect.stringMatching(/moved to another account .* Move them back first: 9ZZ1N 2030-01-20 deposit 100$/)]);
    moved.accountId = tfsa().id;
    expect(await blockers(await two())).toEqual([]);
  });

  it("does not stop an undo when it was deleted, and says what was not put back", async () => {
    await save(await cashOnly([deposit, buy], january));
    const { batch } = await save(await cashOnly([deposit, buy, cancelled]));
    host.accountRows = [];
    host.rows = [];
    // Wealthfolio refuses a whole request that names an account it does not have.
    const { import: imports } = host.activities;
    host.activities.import = async (rows) => { if (rows.some((r) => !host.accountRows.some((a) => a.id === r.accountId))) throw new Error("Record not found"); return imports(rows); };
    expect(await undoImport(host, batch.id)).toMatchObject({ status: "undone", problems: ["1 earlier activities were not put back, because their account was deleted"] });
  });
});

describe("a transfer", () => {
  const usd = (rows: Row[]) => report([account("9ZZ1F", "Cash USD-F", "USD", rows)]);
  const arrives: Row = [DAY, DAY, "EWL", "ISHARES MSCI SWISS ETF", "TFR-IN", "20", "0.00"];
  const cost: Row[] = [
    [DAY, DAY, "EWL", "ISHARES MSCI SWISS ETF", "COST", "-20", "950.00"], [DAY, DAY, "EWL", "ISHARES MSCI SWISS ETF", "COST", "20", "-1,000.00"],
    [DAY, DAY, "", "STARTUP COST ADJUSTMENT", "COST", "", "50.00"],
  ];

  it("gets a book cost that NDEX reports later, and keeps it", async () => {
    await save(await usd([arrives]));
    expect(host.rows[0]!.unitPrice).toBeNull();
    expect((await save(await usd([arrives, ...cost]))).batch).toMatchObject({ replaced: 1, problems: [] });
    expect(host.rows.map((r) => r.unitPrice)).toEqual(["50"]);
    // A report without the cost says nothing against it.
    expect(await planImport(host, await usd([arrives]))).toMatchObject({ toCreate: [], toReplace: [], blockers: [] });
  });

  it("keeps a book cost you added yourself when NDEX reports one later", async () => {
    await save(await usd([arrives]));
    host.rows[0]!.unitPrice = "48";
    expect(await planImport(host, await usd([arrives, ...cost]))).toMatchObject({ toCreate: [], toReplace: [], blockers: [] });
  });

  it("between two listings of a security stays inside the household, although Wealthfolio cannot link it", async () => {
    const bought: Row = [DAY, DAY, "TD", "TORONTO DOMINION BANK", "BUY", "10", "-100.00"];
    const leaves: Row = [DAY, DAY, "TD", "TORONTO DOMINION BANK", "TFROUT", "-10", "0.00"];
    const cad = account("9ZZ1D", "Cash-D", "CAD", [deposit, bought, leaves]);
    const both = () => report([cad, account("9ZZ1F", "Cash USD-F", "USD", [[...leaves.slice(0, 4), "TFR-IN", "10", "0.00"] as unknown as Row])]);
    // First alone, as if it left the household. Then with its other side.
    await save(await report([cad]));
    expect((await save(await both())).batch).toMatchObject({ status: "complete", replaced: 1, problems: [] });
    const legs = host.rows.filter((r) => r.activityType.startsWith("TRANSFER"));
    // Wealthfolio expects a link for every transfer that is not marked external.
    expect(legs.map((r) => [r.activityType, r.assetId, r.group, r.external, (r.metadata as any).addons["ndex-importer"].flow]))
      .toEqual([["TRANSFER_OUT", "TD|CAD", undefined, true, "internal"], ["TRANSFER_IN", "TD|USD", undefined, true, "internal"]]);
    expect(await planImport(host, await both())).toMatchObject({ toCreate: [], toReplace: [], blockers: [] });
  });

  const contribution: Row = [DAY, DAY, "", "CONT TO TFSA 9-ZZ1-N", "TO-TFS", "", "-100.00"];
  const cash = account("9ZZ1D", "Cash-D", "CAD", [deposit, contribution]);
  const tfsa = account("9ZZ1N", "TFSA-N", "CAD", [[DAY, DAY, "", "CONTRIBUTION", "CONT", "", "100.00"]]);

  it.each([["registered", tfsa], ["cash", cash]])("is linked once both sides are known, when only the %s account came first", async (_, alone) => {
    await save(await report([alone]));
    expect((await save(await report([cash, tfsa]))).batch.problems).toEqual([]);
    expect([saved(), pairs()]).toEqual([["DEPOSIT 100", "TRANSFER_IN 100", "TRANSFER_OUT 100"], ["9ZZ1D to 9ZZ1N"]]);
    // A report on one side only does not take the link away.
    expect(await planImport(host, await report([alone]))).toMatchObject({ toCreate: [], toReplace: [], blockers: [] });
  });

  it("goes to the right account among equal ones on one day", async () => {
    const other = { ...tfsa, id: "9ZZ2N" };
    const documents = await report([account("9ZZ1D", "Cash-D", "CAD", [deposit, deposit, [DAY, DAY, "", "CONT TO TFSA 9-ZZ2-N", "TO-TFS", "", "-100.00"]]),
      account("9ZZ2D", "Cash-D", "CAD", [deposit, contribution]), tfsa, other]);
    expect((await save(documents)).batch.problems).toEqual([]);
    expect(pairs()).toEqual(["9ZZ1D to 9ZZ2N", "9ZZ2D to 9ZZ1N"]);
  });

  // NDEX lists 9ZZ1A before 9ZZ1D, and nothing but the earlier import tells which contribution or withdrawal belongs to which.
  const withdrawn = (amount: string): Row => [DAY, DAY, "", "REG ACCOUNT WITHDRAWAL", "DEREG", "", amount];
  it.each([
    ["contribution to a plan", contribution, tfsa.rows, ["9ZZ1A to 9ZZ1N", "9ZZ1D to 9ZZ1N"]],
    ["withdrawal from a plan", withdrawn("100.00"), [...tfsa.rows, withdrawn("-100.00")], ["9ZZ1N to 9ZZ1A", "9ZZ1N to 9ZZ1D"]],
  ])("stays linked as it was when NDEX adds an equal %s a month later", async (_, own, plans, linked) => {
    const [first, second] = ["9ZZ1D", "9ZZ1A"].map((id) => account(id, `Cash-${id.at(-1)}`, "CAD", [deposit, own])) as [AccountSpec, AccountSpec];
    const [one, two] = [plans, [...plans, ...plans]].map((rows) => account("9ZZ1N", "TFSA-N", "CAD", rows)) as [AccountSpec, AccountSpec];
    await save(await report([first, one]));
    expect((await save(await report([second, first, two]))).batch).toMatchObject({ status: "complete", replaced: 0, problems: [] });
    expect(pairs()).toEqual(linked);
  });

  // The same units on one day, from 9ZZ1D to 9ZZ1M and on to 9ZZ1N.
  const units = (code: string, quantity: string): Row => [DAY, DAY, "ZCS", "BMO SHORT CORP BD", code, quantity, "0.00"];
  const [from, to] = [account("9ZZ1D", "Cash-D", "CAD", [deposit, buy, units("TFROUT", "-5")]), account("9ZZ1N", "TFSA-N", "CAD", [units("TFR-IN", "5")])];
  const [arrived, through] = [[units("TFR-IN", "5")], [units("TFR-IN", "5"), units("TFROUT", "-5")]].map((rows) => account("9ZZ1M", "RRSP-M", "CAD", rows)) as [AccountSpec, AccountSpec];

  it.each([
    ["a later report lacks the account that they passed through", [[from, through, to], [from, to]], ["9ZZ1D to 9ZZ1M", "9ZZ1M to 9ZZ1N"]],
    ["NDEX books the account that they passed through a month later", [[from, to], [from, through, to]], ["9ZZ1D to 9ZZ1N"]],
    ["equal units arrive elsewhere in a report without its other side", [[from, arrived], [from, to]], ["9ZZ1D to 9ZZ1M"]],
  ])("stays linked as it was when %s", async (_, months, linked) => {
    for (const accounts of [...months, months[0]!]) {
      expect((await save(await report(accounts))).batch).toMatchObject({ status: "complete", problems: [] });
      expect(pairs()).toEqual(linked);
    }
  });

  it("is linked when NDEX books the account that units passed through a month later, on their way to the listing in the other country", async () => {
    const dollars = account("9ZZ1F", "Cash USD-F", "USD", [units("TFR-IN", "5")]);
    await save(await report([from, dollars]));
    expect(pairs()).toEqual([]);
    expect((await save(await report([from, through, dollars]))).batch).toMatchObject({ status: "complete", replaced: 1, problems: [] });
    expect(pairs()).toEqual(["9ZZ1D to 9ZZ1M"]);
    for (const accounts of [[from, through, dollars], [from, dollars]]) expect(await planImport(host, await report(accounts))).toMatchObject({ toCreate: [], toReplace: [], blockers: [] });
  });

  it("is not made up from equal money that left one account and arrived in another", async () => {
    // Wealthfolio links these two itself, although NDEX says that they went to and came from elsewhere.
    const documents = await report([account("9ZZ1D", "Cash-D", "CAD", [deposit, [DAY, DAY, "", "CASH TRANSFER", "TFROUT", "", "-100.00"]]),
      account("9ZZ2D", "Cash-D", "CAD", [[DAY, DAY, "", "CASH TRANSFER", "TFR-IN", "", "100.00"]])]);
    expect((await save(documents)).batch.problems).toEqual([]);
    expect([saved(), pairs()]).toEqual([["DEPOSIT 100", "TRANSFER_IN 100", "TRANSFER_OUT 100"], []]);
  });

  it("is not confused with equal money from outside", async () => {
    // Wealthfolio links the money that arrives in this account to the contribution, because that comes first.
    const outside = account("9ZZ1F", "Cash-F", "CAD", [[DAY, DAY, "", "CASH TRANSFER", "TFR-IN", "", "100.00"]]);
    expect((await save(await report([outside, cash, tfsa]))).batch.problems).toEqual([]);
    expect(pairs()).toEqual(["9ZZ1D to 9ZZ1N"]);
  });

  it("is not undone while it is linked to an activity of yours, which Wealthfolio would delete too", async () => {
    const mine = await host.accounts.create({ name: "Old broker", currency: "CAD", trackingMode: "TRANSACTIONS" });
    host.rows.push({ id: "own", accountId: mine.id, activityType: "TRANSFER_OUT", date: "2030-01-18T00:00:00+00:00", amount: "100", currency: "CAD", assetId: "" } as never);
    const { batch } = await save(await report([tfsa, account("9ZZ1D", "Cash-D", "CAD", [[DAY, DAY, "", "CASH TRANSFER", "TFR-IN", "", "100.00"]])]));
    const arrived = host.rows.find((r) => r.activityType === "TRANSFER_IN")!.id;
    await host.activities.linkTransfer(arrived, "own");
    await expect(undoImport(host, batch.id)).rejects.toThrow("Some of its transfers are linked to activities that it did not import, and Wealthfolio would delete those too: 9ZZ1D 2030-01-20 transfer in 100.");
    expect([host.rows.length, (await listBatches(host))[0]!.status]).toEqual([3, "complete"]);
    await host.activities.unlinkTransfer(arrived, "own");
    await undoImport(host, batch.id);
    expect(host.rows.map((r) => r.id)).toEqual(["own"]);
  });

  it("is not replaced while it is linked to an activity of yours", async () => {
    await save(await usd([arrives]));
    host.rows.push({ ...host.rows[0]!, id: "own", accountId: "elsewhere", activityType: "TRANSFER_OUT", sourceRecordId: undefined } as never);
    await host.activities.linkTransfer(host.rows[0]!.id, "own");
    expect(await blockers(await usd([arrives, ...cost]))).toEqual([expect.stringMatching(/linked to other activities, which Wealthfolio would delete.*Unlink transfer/)]);
  });
});

describe("an undo", () => {
  it.each([["finished", false], ["was cut off", true]])("is not needed after a wrong guess about where a security is listed, of an import that %s", async (_, cut) => {
    const plan = (rows: Row[], over = {}) => report([account("9ZZ1M", "RRSP-M", "CAD", rows)], over);
    const [day, next] = ["2030/01/10", "2030/02/10"];
    const arrives: Row = [day, day, "XLB", "MATERIALS SEL SEC SPDR", "TFR-IN", "10", "0.00"];
    if (cut) await expect(save(await plan([arrives], january), dyingHost(host, "import", true).host)).rejects.toThrow("PROFILE_LOCKED");
    else await save(await plan([arrives], january));
    const both = await plan([arrives, [next, next, "XLB", "MATERIALS SEL SEC SPDR", "DIVFI", "", "20.00"], [next, next, "XLB", "MATERIALS SEL SEC SPDR FED TAX WITHHELD", "DIVWT", "", "-3.00"]]);
    const refused = await planImport(host, both);
    expect(refused.blockers).toContain("A ticker could refer to two different securities");
    expect(refused.diagnostics.map((d) => d.message)).toContain(`XLB was imported before as a CA listing but now looks like a US one. ${DELETE_XLB}`);
    host.rows = [];
    expect((await save(both)).verified).toBe(true);
    expect([host.rows.map((r) => r.assetId), (await listBatches(host)).map((b) => b.status)]).toEqual([["XLB|USD", "XLB|USD"], ["complete", "complete"]]);
  });

  it("moves a note to the activity that replaces the one it was written on", async () => {
    const dividend = (code: string, amount: string, text = ""): Row => [DAY, DAY, "XLB", `MATERIALS SEL SEC SPDR${text}`, code, "", amount];
    const usd = (...rows: Row[]) => report([account("9ZZ1F", "Cash USD-F", "USD", rows)]);
    await save(await usd(dividend("DIVFI", "20.00")));
    host.rows[0]!.comment = "Special dividend, see letter";
    await save(await usd(dividend("DIVFI", "20.00"), dividend("DIVWT", "-3.00", " FED TAX WITHHELD")));
    expect(host.rows.map((r) => [r.activityType, r.amount, r.comment])).toEqual([["DIVIDEND", "17", "Special dividend, see letter"]]);
  });

  it.each(["-70.00", "-69.50"])("moves a note to the trade that NDEX booked again for %s after it cancelled the first", async (amount) => {
    await save(await cashOnly([deposit, buy], january));
    host.rows.find((r) => r.activityType === "BUY")!.comment = "Ask about this one";
    await save(await cashOnly([deposit, buy, cancelled, [...buy.slice(0, 6), amount] as unknown as Row]));
    expect(host.rows.map((r) => [r.activityType, r.amount, r.comment])).toEqual([["DEPOSIT", "100", null], ["BUY", String(-Number(amount)), "Ask about this one"]]);
  });

  it("puts a note back that was written on a replaced activity", async () => {
    await save(await cashOnly([deposit, buy], january));
    host.rows.find((r) => r.activityType === "BUY")!.comment = "Ask about this one";
    const { batch } = await save(await cashOnly([deposit, buy, cancelled]));
    await undoImport(host, batch.id);
    expect(host.rows.find((r) => r.activityType === "BUY")!.comment).toBe("Ask about this one");
  });
});

it("imports a report with hundreds of rows that are left out, although Wealthfolio limits the size of a stored record", async () => {
  const text = "BMO SHORT CORP BD INDX ETF - DAP/RAP TRANSACTION CANCELLATION UNMATCHED CANCEL UNSOLICITED";
  const rows = Array.from({ length: 500 }, (_, i): Row[] => {
    const day = `2030/01/${String(2 + (i % 28)).padStart(2, "0")}`;
    return [[day, day, "ZCS", text, "BUY", `${i + 1}`, "-70.00"], [day, day, "ZCS", text, "CXLBUY", `-${i + 1}`, "70.00"]];
  }).flat();
  expect((await save(await cashOnly([deposit, ...rows]))).verified).toBe(true);
  expect(saved()).toEqual(["DEPOSIT 100"]);
});
