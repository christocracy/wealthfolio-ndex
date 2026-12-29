import { beforeEach, describe, expect, it } from "vitest";
import { listBatches } from "../../src/persistence/batches";
import { undoImport } from "../../src/persistence/import-service";
import { changeSince, listUpdates, readStatus, runUpdate, type UpdateRecord } from "../../src/persistence/monthly-service";
import { leaveUnfinished } from "../support/cut-off";
import type { FakeHost } from "../support/fake-host";
import { emptyHost, endPrices, FAST, household, importReports, NOW, setPrices, timedUpdate } from "../support/monthly";
import { activityPdf, performancePdf, positionPdf, type Row } from "../support/ndex-pdf";
import { account, accounts, activity, positions } from "../support/scenario";

let host: FakeHost;
const run = () => runUpdate(host, () => {}, NOW, FAST);
const returns = (ending: string) => performancePdf([["February 2030", "70,000", "0", "0", "0", ending, "1,000", "1.43%", "2.00%"]]);
const statuses = (r: Awaited<ReturnType<typeof run>>) => Object.fromEntries(r.steps.map((s) => [s.id, s.status]));
// Projecting retirement takes most of the time, so only the tests about it do it.
beforeEach(async () => { host = await household({ plan: false }); });

describe("the monthly update", () => {
  it("refreshes prices, then recalculates everything in order", async () => {
    host = await household();
    const r = await run();
    expect(r.steps.map((s) => s.id)).toEqual(["prices", "months", "performance", "retirement"]);
    expect(statuses(r)).toMatchObject({ prices: "done", months: "attention", performance: "attention", retirement: "done" });
    expect(r.steps[2]!.details).toEqual(["XLB (US): its prices disagree with your trades. A split may be missing"]);
    expect(r.record!.attention).toBe(2);
    // Exactly the securities held here, once. An empty list would refresh nothing.
    expect(host.synced).toHaveLength(1);
    expect(host.synced[0]!.length).toBeGreaterThan(0);
    expect(new Set(host.synced[0])).toEqual(new Set(host.rows.map((x) => x.assetId).filter(Boolean)));
    expect(r.record).toMatchObject({ value: r.performance!.own.finalValue, netWorth: r.retirement!.netWorth, through: r.performance!.to });
    expect(r.record!.benchmarks).toHaveLength(8);
    // Stops listening once it is done.
    expect(Object.values(host.listeners).map((l) => l.size)).toEqual([0, 0, 0]);
  });

  it("changes no account or activity", async () => {
    const before = JSON.stringify([host.rows, host.accountRows]);
    await run();
    expect(JSON.stringify([host.rows, host.accountRows])).toBe(before);
  });

  it("waits for prices that arrive after the import", async () => {
    host = await household({ prices: false, plan: false });
    host.onSync = () => { setTimeout(() => setPrices(host), 2); return "finished"; };
    const r = await run();
    expect(r.valuation!.months.every((m) => m.status !== "incomplete")).toBe(true);
    expect(r.record).not.toBeNull();
  });

  it("names securities whose prices did not come, although Wealthfolio reports success", async () => {
    const key = "ZCS|CAD";
    host.priceTable.set(key, host.priceTable.get(key)!.filter(([d]) => d <= "2030-02-25"));
    const r = await run();
    expect(r.steps[0]).toMatchObject({ status: "attention", details: ["ZCS (Canada): the newest price is from 2030-02-25"] });
    // Once the price comes, nothing is left to report.
    host = await household({ plan: false });
    const all = host.priceTable.get(key)!;
    host.priceTable.set(key, all.slice(0, 20));
    host.onSync = () => { setTimeout(() => host.priceTable.set(key, all), 2); return "finished"; };
    expect((await run()).steps[0]).toMatchObject({ status: "done", details: [] });
  });

  it("outlasts other jobs, whose finished signal looks the same", async () => {
    const [key, reads] = ["ZCS|CAD", { count: 0 }];
    const all = host.priceTable.get(key)!;
    const { getHistory } = host.quotes;
    // Every check reads each price once. This one arrives at the given check, after another job's signal.
    const arrive = (at: number, signalAt = 0) => {
      host.priceTable.set(key, all.slice(0, 20));
      reads.count = 0;
      host.quotes.getHistory = async (id) => {
        if (id === key && ++reads.count === signalAt) host.signal("started", "finished");
        if (id === key && reads.count === at) host.priceTable.set(key, all);
        return getHistory(id);
      };
    };
    const prices = async () => (await run()).steps[0]!;
    arrive(6);
    expect(await prices()).toMatchObject({ status: "done", details: [] });
    arrive(11, 6);
    expect(await prices()).toMatchObject({ status: "done", details: [] });
    arrive(11);
    expect(await prices()).toMatchObject({ status: "attention", details: [expect.stringContaining("ZCS (Canada)")] });
    expect(host.listeners.finished.size).toBe(0);
  });

  it("does not take the end of an earlier job for its own", async () => {
    host = await household();
    const id = host.accountRows[0]!.id;
    const before = host.worth.get(id)!;
    const recalculated = () => { host.worth.set(id, { total: "60000.25" }); host.signal("finished"); };
    // One job was already running. The one asked for here ends after it, with the new value.
    const { result } = await timedUpdate(host, [2, () => host.signal("finished")], [8, () => host.signal("started")], [9, recalculated]);
    const right = (await run()).record!.netWorth;
    expect([result.steps[0]!.status, result.record!.netWorth]).toEqual(["done", right]);
    // All prices can be there while it still recalculates.
    host.worth.set(id, before);
    const again = await timedUpdate(host, [1, () => host.signal("started", "finished", "started")], [30, recalculated]);
    expect(again.result.record!.netWorth).toBe(right);
  });

  it("waits as long as a download lasts, and says so when it lasts too long", async () => {
    const empty = () => household({ prices: false, plan: false });
    host = await empty();
    const slow = await timedUpdate(host, [2, () => host.signal("finished", "started")], [100, () => setPrices(host)], [101, () => host.signal("finished")]);
    expect(slow.result.steps[0]).toMatchObject({ status: "done", details: [] });
    host = await empty();
    const stuck = await timedUpdate(host, [2, () => host.signal("started")]);
    expect(stuck.result.steps[0]!.details[0]).toContain("Wealthfolio has not finished yet");
    expect(stuck.seconds).toBeLessThan(240);
  });

  it("reports that its own refresh failed, also after another job has ended, unless a second try worked", async () => {
    const [ended, failed] = [() => host.signal("started", "finished"), () => host.signal("started", "failed", "finished")];
    const step = async (...events: Parameters<typeof timedUpdate>[1][]) => (await timedUpdate(host, ...events)).result.steps[0]!;
    endPrices(host, "2030-02-20");
    expect((await step([2, ended], [6, failed])).details[0]).toContain("reported a problem");
    expect((await step([2, failed], [20, ended])).details[0]).toContain("the newest price is from 2030-02-20");
  });

  it("does not ask a silent server again and again", async () => {
    const { request } = host.network;
    const silent = (name: string) => {
      host.requests = [];
      host.network.request = async (r) => {
        if (!r.url.includes(name)) return request(r);
        host.requests.push(r.url);
        await new Promise((done) => setTimeout(done, 20_000));
        throw new Error("The operation could not be completed.");
      };
    };
    const ended = [1, () => host.signal("started", "finished")] as const;
    host.priceTable.set("ZCS|CAD", host.priceTable.get("ZCS|CAD")!.slice(0, -3));
    silent("bankofcanada");
    await timedUpdate(host, [...ended]);
    // Once for the month-ends and once for the returns, but not at every look for the late price.
    expect(host.requests.filter((u) => u.includes("bankofcanada"))).toHaveLength(2);
    silent("yahoo");
    const { result } = await timedUpdate(host, [...ended]);
    expect(host.requests.filter((u) => u.includes("yahoo"))).toHaveLength(2);
    expect(result.performance!.benchmarks.every((b) => b.problem === "Yahoo Finance could not be reached")).toBe(true);
  });

  it("waits for the price of a security that was sold, or names it", async () => {
    host = emptyHost();
    const clf = host.priceTable.get("CLF|CAD")!;
    host.priceTable.delete("CLF|CAD");
    await importReports(host, await activityPdf(activity({ accounts: [account("9ZZ1D", "Cash-D", "CAD", [
      ["2030/01/02", "2030/01/02", "", "EFT", "ETIN", "", "50,000.00"],
      ["2030/01/03", "2030/01/04", "ZCS", "BMO SHORT CORP BD INDX ETF", "BUY", "1,000", "-14,000.00"],
      ["2030/01/04", "2030/01/04", "CLF", "ISHARES 1-5Y LAD GOV BD", "BUY", "100", "-1,800.00"],
      ["2030/01/18", "2030/01/18", "CLF", "ISHARES 1-5Y LAD GOV BD", "SELL", "-100", "1,800.00"],
    ])] })));
    expect((await run()).steps[0]).toMatchObject({ status: "attention", details: ["CLF (Canada): no market price"] });
    host.onSync = () => { setTimeout(() => host.priceTable.set("CLF|CAD", clf), 3); return "finished"; };
    expect(statuses(await run())).toMatchObject({ prices: "done", performance: "done" });
  });

  it("needs no price for a security that was held on no evening, unless it came from outside", async () => {
    host = emptyHost();
    host.priceTable.delete("CLF|CAD");
    const day = "2030/01/04";
    const sold: Row = [day, day, "CLF", "ISHARES 1-5Y LAD GOV BD", "SELL", "-100", "1,800.00"];
    const report = async (came: Row) => activityPdf(activity({ accounts: [account("9ZZ1D", "Cash-D", "CAD", [
      ["2030/01/02", "2030/01/02", "", "EFT", "ETIN", "", "50,000.00"],
      ["2030/01/03", "2030/01/04", "ZCS", "BMO SHORT CORP BD INDX ETF", "BUY", "1,000", "-14,000.00"], came, sold,
    ])] }));
    await importReports(host, await report([day, day, "CLF", "ISHARES 1-5Y LAD GOV BD", "BUY", "100", "-1,800.00"]));
    const r = await run();
    expect(r.steps[0]).toMatchObject({ status: "done", details: [] });
    expect(r.record).not.toBeNull();

    host = emptyHost();
    host.priceTable.delete("CLF|CAD");
    await importReports(host, await report([day, day, "CLF", "ISHARES 1-5Y LAD GOV BD", "TFR-IN", "100", "0.00"]));
    expect((await run()).steps[0]).toMatchObject({ status: "attention", details: ["CLF (Canada): no market price"] });
  });

  it("shows a gap once, however late the return report or the prices come", async () => {
    const months = async () => (await run()).steps[1]!;
    const seen = { status: "done", details: ["Seen before: 2030-02 (0.302%)"] };
    host = emptyHost();
    await importReports(host, await activityPdf(activity()));
    await run();
    await importReports(host, await returns("71,681"));
    expect(await months()).toMatchObject({ status: "attention", details: [expect.stringMatching(/^2030-02: 0\.302%/)] });
    expect(await months()).toMatchObject(seen);

    host = emptyHost();
    endPrices(host, "2030-02-22");
    await importReports(host, await activityPdf(activity()), await returns("71,681"));
    expect((await months()).details[0]).toMatch(/^2030-02: .+% from NDEX\. The month's last price is from 2030-02-22, so that day was compared$/);
    setPrices(host);
    expect(await months()).toMatchObject({ status: "attention", details: [expect.stringContaining("more than that day's prices explain")] });
    expect(await months()).toMatchObject(seen);
  });

  it("does not call a comparison done when the position report is from a later day", async () => {
    host = emptyHost();
    await importReports(host, await activityPdf(activity()));
    await importReports(host, await positionPdf("March 1, 2030", "1.4000", positions()));
    const late = expect.stringContaining("The position report of 2030-03-01 is from after the last day your activity reports cover");
    expect((await run()).steps[1]).toMatchObject({ status: "skipped", details: [late] });
    await importReports(host, await returns("71,897"));
    expect((await run()).steps[1]).toMatchObject({ status: "done", details: [late] });
  });

  it("names units that stay behind although NDEX does not list them", async () => {
    host = emptyHost();
    await importReports(host, await activityPdf(activity()), await positionPdf("February 28, 2030", "1.4000", positions()));
    expect((await run()).steps[1]).toMatchObject({ status: "done", details: [] });
    // All XIN left again. You delete the second transfer.
    const day = "2030/01/10";
    const [arrives, leaves]: Row[] = [[day, day, "XIN", "ISHARES MSCI EAFE CAD HDG", "TFR-IN", "5", "0.00"], [day, day, "XIN", "ISHARES MSCI EAFE CAD HDG", "TFROUT", "-5", "0.00"]];
    const [first, ...others] = accounts();
    await importReports(host, await activityPdf(activity({ accounts: [{ ...first!, rows: [...first!.rows, arrives!, leaves!] }, ...others] })));
    host.priceTable.set("XIN|CAD", host.priceTable.get("ZCS|CAD")!);
    expect((await run()).steps[1]).toMatchObject({ status: "done", details: [] });
    host.rows = host.rows.filter((r) => !(r.assetSymbol === "XIN" && r.activityType === "TRANSFER_OUT"));
    expect((await run()).steps[1]).toMatchObject({ status: "attention", details: ["Units or cash do not match the position report of 2030-02-28. It does not list XIN (Canada). Drop it in again together with the activity report to see where they differ"] });
  });

  it("asks for a new position report once NDEX entered something under an earlier date", async () => {
    host = emptyHost();
    await importReports(host, await activityPdf(activity()), await positionPdf("February 28, 2030", "1.4000", positions()));
    const [first, ...others] = accounts();
    const late: Row = ["2030/02/27", "2030/02/27", "", "EFT", "ETIN", "", "500.00"];
    await importReports(host, await activityPdf(activity({ end: "March 1, 2030", closingDate: "2030/03/01", accounts: [account("9ZZ1D", "Cash-D", "CAD", [...first!.rows, late]), ...others] })));
    expect((await run()).steps[1]).toMatchObject({ status: "attention", details: ["Units or cash do not match the position report of 2030-02-28. NDEX may have entered something since, under an earlier date. Import a position report as of 2030-03-01 to check again"] });
  });

  it("flags a month that differs from NDEX once, unless the gap is large", async () => {
    const months = async () => (await run()).steps[1]!;
    expect(await months()).toMatchObject({ status: "attention", details: [expect.stringMatching(/^2030-02: 1\.264%/)] });
    expect(await months()).toMatchObject({ status: "attention" });
    const saved = [...host.kv.keys()].find((k) => k.startsWith("report.performance."))!;
    const rebuilt = (await run()).valuation!.months[0]!.rebuilt!;
    host.kv.set(saved, host.kv.get(saved)!.replace(/"endingValue":"[^"]+"/, `"endingValue":"${(Number(rebuilt) * 0.997).toFixed(0)}"`));
    expect(await months()).toMatchObject({ status: "done", details: [expect.stringContaining("Seen before: 2030-02 (0.3")] });
  });

  it("says what is missing for a month that cannot be compared", async () => {
    endPrices(host, "2030-02-20");
    expect((await run()).steps[1]!.details).toEqual(["2030-02: missing a price from the last week of the month"]);
    setPrices(host);
    host.priceTable.delete("EWL|USD");
    expect((await run()).steps[1]!.details).toEqual(["2030-02: missing price of 20 units of EWL (US)"]);
  });

  it("counts a deposit on the last weekend of a month in one update only", async () => {
    // 30 June 2030 is a Sunday.
    const weekdays = Array.from({ length: 92 }, (_, i) => new Date(Date.UTC(2030, 4, 1 + i))).filter((d) => d.getUTCDay() % 6).map((d) => d.toISOString().slice(0, 10));
    host = emptyHost();
    host.bankOfCanada = weekdays.map((d) => [d, "1.4000"]);
    const update = async (arrives: string, end: string, closingDate: string) => {
      host.priceTable = new Map([["ZCS|CAD", weekdays.filter((d) => d <= closingDate.replaceAll("/", "-")).map((d) => [d, 14] as const)]]);
      await importReports(host, await activityPdf(activity({ start: "May 1, 2030", end, openingDate: "2030/04/30", closingDate, accounts: [account("9ZZ1D", "Cash-D", "CAD", [
        ["2030/05/06", "2030/05/06", "", "EFT", "ETIN", "", "50,000.00"], ["2030/05/07", "2030/05/08", "ZCS", "BMO SHORT CORP BD INDX ETF", "BUY", "1,000", "-14,000.00"],
        [arrives, arrives, "", "EFT", "ETIN", "", "10,000.00"],
      ])] })));
      return (await run()).change;
    };
    expect(await update("2030/06/30", "June 30, 2030", "2030/06/30")).toMatchObject({ added: "10000.00", now: "60000.00" });
    expect(await update("2030/06/30", "July 31, 2030", "2030/07/31")).toMatchObject({ since: "2030-06-30", before: "60000.00", added: "0.00", now: "60000.00", recorded: null });
    // The same when the reports ended on a weekend in the middle of a month, which has no value of its own afterwards.
    host = Object.assign(emptyHost(), { bankOfCanada: host.bankOfCanada });
    expect(await update("2030/06/15", "June 16, 2030", "2030/06/16")).toMatchObject({ added: "10000.00", now: "60000.00" });
    expect(await update("2030/06/15", "June 30, 2030", "2030/06/30")).toMatchObject({ since: "2030-06-15", before: "60000.00", added: "0.00", now: "60000.00", recorded: null });
  });

  it("asks for a look at missing prices once, and only lists them after that", async () => {
    host.priceTable.set("ZCS|CAD", host.priceTable.get("ZCS|CAD")!.filter(([d]) => d < "2030-02-15" || d > "2030-02-20"));
    const words = async () => (await run()).steps[2]!.details.filter((d) => d.includes("no market price, and"));
    expect(await words()).toEqual([expect.stringMatching(/^Some days have no market price, .*: ZCS \(Canada\) after 2030-02-14, until 2030-02-20$/)]);
    expect(await words()).toEqual([expect.stringMatching(/^Seen before: Some days have no market price, .*: ZCS \(Canada\) after 2030-02-14, until 2030-02-20$/)]);
  });

  it("says so when prices never arrive, and gives no total", async () => {
    host = await household({ prices: false, plan: false });
    const r = await run();
    expect(statuses(r)).toMatchObject({ prices: "attention", months: "attention", performance: "failed" });
    expect(r.record).toBeNull();
    expect(await listUpdates(host)).toEqual([]);
  });

  it("carries on with the prices it has when Wealthfolio fails or is slow", async () => {
    host.onSync = () => "failed";
    let r = await run();
    expect(r.steps[0]).toMatchObject({ status: "attention", details: [expect.stringContaining("reported a problem")] });
    expect(r.record).not.toBeNull();
    host.onSync = () => "silent";
    const [key, all, late] = ["ZCS|CAD", host.priceTable.get("ZCS|CAD")!, expect.stringContaining("has not finished yet")];
    expect((await run()).steps[0]).toMatchObject({ status: "attention", details: [late] });
    host.priceTable.set(key, all.slice(0, 20));
    r = await run();
    expect(r.steps[0]).toMatchObject({ status: "attention", details: [late, expect.stringContaining("ZCS (Canada)")] });
    host.priceTable.set(key, all);
    // macOS pauses a hidden window. Afterwards the wait can run out just before the signals arrive.
    const { getHistory } = host.quotes;
    host.quotes.getHistory = async (id) => { host.quotes.getHistory = getHistory; host.signal("started", "finished"); return getHistory(id); };
    expect((await run()).steps[0]).toMatchObject({ status: "done", details: [] });
    host.onSync = () => { throw new Error("Connection lost"); };
    r = await run();
    expect(r.steps[0]).toMatchObject({ status: "failed", details: ["Connection lost"] });
    expect(r.record).not.toBeNull();
    expect(host.listeners.finished.size).toBe(0);
  });

  it("skips retirement until the page is filled in, without holding up the rest", async () => {
    const r = await run();
    expect(statuses(r)).toMatchObject({ performance: "attention", retirement: "skipped" });
    expect(r.record).toMatchObject({ netWorth: null, affordable: null });
    expect(r.steps[3]!.details).toEqual(["The retirement page still needs some facts from you"]);
    // It names an archived account then too.
    host.accountRows.find((a) => a.accountNumber === "9ZZ1M")!.isArchived = true;
    expect((await run()).steps[3]).toMatchObject({ status: "skipped", details: [expect.stringMatching(/^Not counted, because archived in Wealthfolio: RRSP CAD 9ZZ1M\. /), "The retirement page still needs some facts from you"] });
  });

  it("says when Wealthfolio lacks a value, and keeps the net worth of the update before", async () => {
    host = await household();
    const first = (await run()).record!;
    host.worth.set(host.accountRows[0]!.id, { total: "9000.00", status: "partial_unpriced" });
    const r = await run();
    expect(r.steps[3]).toMatchObject({ status: "skipped", details: [expect.stringMatching(/Wealthfolio has no complete value for it yet$/)] });
    expect(await listUpdates(host)).toMatchObject([{ netWorth: first.netWorth, affordable: first.affordable }]);
  });

  it("goes on with the retirement plan without an archived account, but names it", async () => {
    host = await household();
    const all = (await run()).retirement!.netWorth;
    host.accountRows.find((a) => a.accountNumber === "9ZZ1M")!.isArchived = true;
    const r = await run();
    expect(statuses(r)).toMatchObject({ performance: "failed", retirement: "attention" });
    expect(r.steps[3]!.details).toEqual([expect.stringMatching(/^Not counted, because archived in Wealthfolio: RRSP CAD 9ZZ1M\. /)]);
    expect(Number(r.retirement!.netWorth)).toBeLessThan(Number(all));
  });

  it("keeps one record for each day covered, however often it runs", async () => {
    await run();
    await run();
    const [first] = await listUpdates(host);
    // A later import of figures alone covers the same day. Undoing it brings the earlier record back.
    const { batch } = await importReports(host, await returns("72,000"));
    await run();
    expect(await listUpdates(host)).toMatchObject([{ batchId: batch.id }]);
    await undoImport(host, batch.id);
    expect(await listUpdates(host)).toEqual([first]);
  });

  it("forgets an update when its import is undone", async () => {
    await run();
    await undoImport(host, (await listBatches(host))[0]!.id);
    expect(await listUpdates(host)).toEqual([]);
    await expect(run()).rejects.toThrow("Import your NDEX reports first");
    expect(await readStatus(host, "2030-03-04")).toMatchObject({ month: "2030-02", due: true });
  });

  it("keeps no result while an import is not finished", async () => {
    await leaveUnfinished(host);
    await expect(run()).rejects.toThrow("An earlier import is still unfinished");
    expect(host.synced).toEqual([]);
    expect(await listUpdates(host)).toEqual([]);
  });

  it("knows what the import covered", async () => {
    const s = await readStatus(host, "2030-03-04");
    expect(s.reports.find((r) => r.report === "performance")).toMatchObject({ have: true });
    expect(s.reports.find((r) => r.report === "position")).toMatchObject({ have: false });
  });
});

describe("the change since the last update", () => {
  const p = (values: string[], invested: string[]) =>
    ({ to: "2030-02-28", dates: ["2030-01-30", "2030-01-31", "2030-02-27", "2030-02-28"], values, invested }) as never;
  const earlier = (through: string, value: string) => ({ through, value }) as UpdateRecord;
  const now = p(["90", "100", "150", "160"], ["80", "80", "120", "120"]);

  it("separates money added from gains", () => {
    expect(changeSince(now)).toEqual({ since: "2030-01-31", before: "100.00", added: "40.00", gain: "20.00", now: "160.00", recorded: null });
    expect(changeSince(now, earlier("2030-01-30", "90.05"))).toMatchObject({ since: "2030-01-30", before: "90.00", gain: "30.00", recorded: null });
  });
  it("points out when an earlier value has changed", () => {
    expect(changeSince(now, earlier("2030-01-30", "91.00"))!.recorded).toBe("91.00");
  });
  it("says nothing on the first month", () => {
    expect(changeSince({ to: "2030-02-28", dates: ["2030-02-27", "2030-02-28"], values: ["1", "2"], invested: ["1", "1"] } as never)).toBeNull();
  });
});
