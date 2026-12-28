/** Cuts imports and undos off at every single call to Wealthfolio. Finishing or undoing must always lead to exactly the right state. */
import { beforeAll, describe, expect, it } from "vitest";
import { parseDocument } from "../../src/ingestion/parse-document";
import type { ParsedDocument } from "../../src/ingestion/types";
import { listBatches } from "../../src/persistence/batches";
import { commitImport, planImport, undoImport } from "../../src/persistence/import-service";
import { dyingHost } from "../support/cut-off";
import { FakeHost } from "../support/fake-host";
import { activityPdf, positionPdf, type AccountSpec } from "../support/ndex-pdf";
import { account, accounts, activity, positions } from "../support/scenario";

let tick = 0;
const later = () => new Date(Date.UTC(2030, 2, 1, 0, 0, tick++));
const report = async (specs: AccountSpec[], over = {}) => parseDocument("a.pdf", await activityPdf(activity({ accounts: specs, ...over })));

const day = "2030/01/20";
type Row = AccountSpec["rows"][number];
const fund: Row = [day, day, "", "EFT", "ETIN", "", "100.00"];
const buy: Row = [day, day, "ZCS", "BMO SHORT CORP BD", "BUY", "5", "-70.00"];
const cancel: Row = [day, day, "ZCS", "BMO SHORT CORP BD", "CXLBUY", "-5", "70.00"];
const more: Row = ["2030/01/21", "2030/01/21", "", "EFT", "ETIN", "", "25.00"];
const one = (...rows: Row[]) => [account("9ZZ1D", "Cash-D", "CAD", rows)];

/** `next` is what finishes the import. Without it, the same reports are dropped in again. */
interface Scenario { before: ParsedDocument[][]; documents: ParsedDocument[]; next?: ParsedDocument[] }
const NAMES = ["a first import", "a first import, finished by next month's report", "an import of reported figures only", "a report that replaces an activity and adds one"] as const;
const scenarios = {} as Record<(typeof NAMES)[number], Scenario>;
beforeAll(async () => {
  // Each report is printed after the one made before it, so January comes first.
  const january = await report(accounts().map((a) => account(a.id, a.label, a.currency, a.rows.filter((r) => r[0] < "2030/02/01"))), { end: "January 31, 2030", closingDate: "2030/01/31" });
  const [all, holdings] = [await report(accounts()), await parseDocument("h.pdf", await positionPdf("February 28, 2030", "1.4000", positions()))];
  scenarios["a first import"] = { before: [], documents: [all, holdings] };
  scenarios["a first import, finished by next month's report"] = { before: [], documents: [january], next: [all, holdings] };
  scenarios["an import of reported figures only"] = { before: [[all]], documents: [holdings] };
  scenarios["a report that replaces an activity and adds one"] = { before: [[await report(one(fund, buy))]], documents: [await report(one(fund, buy, cancel, more))] };
});

/** Everything that counts: each activity with its listing and partner, and the saved reports. Ids and batches may differ. */
const state = (h: FakeHost) => JSON.stringify([
  h.rows.map((r) => [r.sourceRecordId, r.activityType, r.date, r.assetId, r.quantity, r.amount,
    r.group ? h.rows.find((x) => x.group === r.group && x.id !== r.id)?.sourceRecordId ?? "NO PARTNER" : ""].join("|")).sort(),
  [...h.kv].filter(([k]) => k.startsWith("report.")).sort(),
]);
/** The activities alone. Finishing an import links transfers, and undoing that may leave them linked. */
const activities = (h: FakeHost) => h.rows.map((r) => [r.sourceRecordId, r.activityType, r.date, r.quantity, r.amount].join("|")).sort().join();
const run = async (h: FakeHost, documents: ParsedDocument[]) => commitImport(h, await planImport(h, documents), undefined, later());
const statuses = async (h: FakeHost) => (await listBatches(h)).map((b) => b.status);

describe.each(NAMES)("%s", (name) => {
  const start = async () => {
    const host = new FakeHost();
    for (const d of scenarios[name].before) await run(host, d);
    const keep = (await listBatches(host)).map((b) => b.id);
    const undoAll = async () => {
      for (const b of (await listBatches(host)).filter((x) => x.status !== "undone" && !keep.includes(x.id)).reverse()) await undoImport(host, b.id);
    };
    /** What the page does when reports are dropped in. False when it has nothing to offer, or when the import fails. */
    const importAgain = async (documents: ParsedDocument[]) => {
      const p = await planImport(host, documents);
      return !p.blockers.length && Boolean(p.toCreate.length || p.toReplace.length || p.unfinished || p.finishes || p.snapshots.length)
        && (await commitImport(host, p, undefined, later())).verified;
    };
    /** Undoing only the import that finished an earlier one must leave everything as it was, also in the history. */
    const undoLast = async (documents: ParsedDocument[]) => {
      const [was, held] = [await statuses(host), activities(host)];
      if (!await importAgain(documents)) return true;
      await undoImport(host, (await listBatches(host)).filter((b) => b.status !== "undone").at(-1)!.id);
      return activities(host) === held && (await statuses(host)).join() === [...was, "undone"].join();
    };
    return { host, undoAll, undoLast, importAgain };
  };
  const wrong: string[] = [];
  const check = (where: string, what: string, ok: boolean) => { if (!ok) wrong.push(`${where}: ${what}`); };

  it.each([["before", false], ["right after", true]])("can be cut off %s any call is carried out", async (_, lost) => {
    const { documents, next = documents } = scenarios[name];
    const whole = await start();
    const empty = state(whole.host);
    const counter = dyingHost(whole.host, Infinity, lost);
    await commitImport(counter.host, await planImport(whole.host, documents), undefined, later());
    if (next !== documents) await run(whole.host, next);
    const [full, calls] = [state(whole.host), counter.calls()];
    wrong.length = 0;
    const cut = async (n: number) => {
      const s = await start();
      await commitImport(dyingHost(s.host, n, lost).host, await planImport(s.host, documents), undefined, later()).then(() => check(`call ${n}`, "not cut off", false), () => {});
      return s;
    };
    for (let n = 1; n <= calls; n++) {
      const a = await cut(n);
      const where = `call ${n} of ${calls} (${(await statuses(a.host)).join()})`;
      // Only the last call of all leaves nothing to finish, when its answer is lost.
      const over = state(a.host) === full && (await statuses(a.host)).every((s) => s === "complete");
      check(where, "cannot be finished", over || await a.importAgain(next));
      check(where, "finished, but different", state(a.host) === full);
      check(where, `finished, but still ${(await statuses(a.host)).join()}`, (await statuses(a.host)).every((s) => s === "complete"));
      await a.undoAll();
      check(where, "finished and undone, but different", state(a.host) === empty);

      const b = await cut(n);
      check(where, "not as before once the import that finished it is undone", await b.undoLast(next));
      await b.undoAll();
      check(where, "undone, but different", state(b.host) === empty);

      const c = await cut(n);
      await c.undoAll();
      check(where, "undone at once, but different", state(c.host) === empty);
    }
    expect(calls).toBeGreaterThan(5);
    expect(wrong).toEqual([]);
  });

  it.each([["before", false], ["right after", true]])("can have its undo cut off %s any call is carried out", async (_, lost) => {
    const { documents } = scenarios[name];
    const whole = await start();
    const empty = state(whole.host);
    const { batch } = await run(whole.host, documents);
    const full = state(whole.host);
    const counter = dyingHost(whole.host, Infinity, lost);
    await undoImport(counter.host, batch.id);
    const calls = counter.calls();
    wrong.length = 0;
    const cut = async (n: number) => {
      const s = await start();
      const { id } = (await run(s.host, documents)).batch;
      await undoImport(dyingHost(s.host, n, lost).host, id).then(() => check(`call ${n}`, "not cut off", false), () => {});
      return { ...s, status: (await listBatches(s.host)).find((b) => b.id === id)!.status };
    };
    for (let n = 1; n <= calls; n++) {
      const a = await cut(n);
      const where = `call ${n} of ${calls} (${a.status})`;
      check(where, "looks complete, but part of it is gone", a.status !== "complete" || state(a.host) === full);
      await a.undoAll();
      check(where, "undone, but different", state(a.host) === empty);

      const b = await cut(n);
      check(where, "cannot be imported again", b.status === "complete" || await b.importAgain(documents));
      check(where, "imported again, but different", state(b.host) === full);
      check(where, `imported again, but still ${(await statuses(b.host)).join()}`, (await statuses(b.host)).every((s) => s === "complete" || s === "undone"));
      await b.undoAll();
      check(where, "imported again and undone, but different", state(b.host) === empty);

      const c = await cut(n);
      check(where, "not as before once the import that brought it back is undone", c.status === "complete" || await c.undoLast(documents));
      await c.undoAll();
      check(where, "undone in the end, but different", state(c.host) === empty);
    }
    expect(calls).toBeGreaterThan(5);
    expect(wrong).toEqual([]);
  });

  it("can be cut off a second time while it is being finished", async () => {
    const { documents, next = documents } = scenarios[name];
    const whole = await start();
    const empty = state(whole.host);
    await run(whole.host, documents);
    if (next !== documents) await run(whole.host, next);
    const full = state(whole.host);
    wrong.length = 0;
    const cutTwice = async (first: number, second: number) => {
      const s = await start();
      const cut = async (d: ParsedDocument[], n: number) => commitImport(dyingHost(s.host, n, n % 2 === 0).host, await planImport(s.host, d), undefined, later()).then(() => {}, () => {});
      await cut(documents, first);
      const was = await statuses(s.host);
      await cut(next, second);
      return { ...s, was };
    };
    // Every second cut, after first cuts spread over the import.
    for (let first = 2; first < 40; first += 4)
      for (let second = 1; second < 45; second++) {
        const a = await cutTwice(first, second);
        const where = `calls ${first} and ${second} (${(await statuses(a.host)).join()})`;
        const over = state(a.host) === full && (await statuses(a.host)).every((x) => x === "complete");
        check(where, "cannot be finished", over || await a.importAgain(next));
        check(where, "finished, but different", state(a.host) === full && (await statuses(a.host)).every((x) => x === "complete"));
        await a.undoAll();
        check(where, "finished and undone, but different", state(a.host) === empty);

        const b = await cutTwice(first, second);
        const newest = (await listBatches(b.host)).at(-1);
        if (!newest || (await listBatches(b.host)).length === b.was.length) continue;
        await undoImport(b.host, newest.id);
        check(where, "the first import looks different once the second is undone", (await statuses(b.host)).join() === [...b.was, "undone"].join());
      }
    expect(wrong).toEqual([]);
  });
});
