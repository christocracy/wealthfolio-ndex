/**
 * Imports into a real, empty Wealthfolio server and compares what its own
 * portfolio engine computes with the reports. Set NDEX_LIVE_URL to run it.
 * NDEX_LIVE_REPORTS points at other reports; the default is the invented household.
 */
import Decimal from "decimal.js";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { parseDocument } from "../../src/ingestion/parse-document";
import type { ParsedDocument } from "../../src/ingestion/types";
import { buildSnapshot } from "../../src/analytics/snapshot";
import { securityLabel } from "../../src/normalization/types";
import { listBatches } from "../../src/persistence/batches";
import { commitImport, planImport, undoImport, type ImportPlan } from "../../src/persistence/import-service";
import { listUpdates, readStatus, runUpdate } from "../../src/persistence/monthly-service";
import { calculatePerformance } from "../../src/persistence/performance-service";
import { calculateRetirement, readHousehold, savePlan } from "../../src/persistence/retirement-service";
import { checkValuation } from "../../src/persistence/valuation-service";
import { replay } from "../../src/reconciliation/ledger";
import { HttpHost } from "../support/http-host";
import { activityPdf, realizedPdf, unrealizedPdf, type Row } from "../support/ndex-pdf";
import { full } from "../support/plan";
import { account, activity, holdings, inYear, sales } from "../support/scenario";

const url = process.env.NDEX_LIVE_URL;
const dir = process.env.NDEX_LIVE_REPORTS;

describe.skipIf(!url)("a real Wealthfolio server", { timeout: 60_000 }, () => {
  const host = new HttpHost(url!, process.env.NDEX_LIVE_US_MIC);
  let documents: ParsedDocument[];
  let plan: ImportPlan;

  beforeAll(async () => {
    if (!dir) throw new Error("Set NDEX_LIVE_REPORTS to a folder of reports, such as the output of pnpm sample");
    if ((await host.accounts.getAll()).length) throw new Error("This Wealthfolio is not empty. Use a throwaway one");
    if (process.env.NDEX_LIVE_US_MIC) await host.prepareOffline();
    documents = [];
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".pdf")).sort())
      documents.push(await parseDocument(f, new Uint8Array(readFileSync(join(dir, f)))));
    plan = await planImport(host, documents);
  }, 60_000);

  it("imports everything and verifies it", async () => {
    expect(plan.blockers).toEqual([]);
    const steps: string[] = [];
    const start = Date.now();
    const outcome = await commitImport(host, plan, (s) => { steps.push(`${((Date.now() - start) / 1000).toFixed(1)}s ${s}`); });
    console.log(steps.join("\n"), `\n${((Date.now() - start) / 1000).toFixed(1)}s done`);
    expect(outcome.batch.problems).toEqual([]);
    expect(outcome).toMatchObject({ verified: true, batch: { imported: plan.toCreate.length } });
  });

  // Straight after the import, as in the app, when the first prices are still on their way.
  it("refreshes prices and recalculates everything after the import", { timeout: 180_000 }, async () => {
    const start = Date.now();
    const seen: string[] = [];
    // Offline, no price will ever come, so there is no point in waiting long for one.
    const timing = process.env.NDEX_LIVE_US_MIC ? { finish: 60_000, retry: 300 } : undefined;
    const r = await runUpdate(host, (s) => { seen.push(`${((Date.now() - start) / 1000).toFixed(1)}s ${s}`); }, new Date(), timing);
    console.log(seen.filter((s) => !/ of \d+\)/.test(s)).join("\n"), `\n${((Date.now() - start) / 1000).toFixed(1)}s done\n`, r.steps.map((s) => `${s.name}: ${s.status} (${s.details.length})`).join("\n"));
    // A server without price providers has to name every security held, and never claim to be done.
    const held = replay(plan.normalized!.activities).units;
    const unpriced = [...new Set([...held.values()].flatMap((u) => [...u].filter(([, n]) => !n.isZero()).map(([key]) => `${securityLabel(key)}: no market price`)))].sort();
    expect(r.steps[0]).toMatchObject(process.env.NDEX_LIVE_US_MIC ? { id: "prices", status: "attention", details: unpriced } : { id: "prices", status: "done", details: [] });
    expect(r.steps[3]).toMatchObject({ id: "retirement", status: "skipped" });
    const status = await readStatus(host);
    expect(status.reports.length).toBe(3);
    if (!process.env.NDEX_LIVE_PRICES) return;
    expect(r.valuation!.months.filter((m) => m.status === "incomplete")).toEqual([]);
    expect(r.performance!.benchmarks.map((b) => b.problem)).toEqual(r.performance!.benchmarks.map(() => null));
    expect(await listUpdates(host)).toEqual([r.record]);
    const { before, added, gain, now } = r.change!;
    expect(new Decimal(before).plus(added).plus(gain).toFixed(2)).toBe(now);
    // What an assistant could read names no account, number or security.
    const text = JSON.stringify(buildSnapshot(r));
    const accounts = await host.accounts.getAll();
    const symbols = [...new Set((await host.activities.getAll()).map((x) => x.assetSymbol).filter(Boolean))].map((x) => `"${x}"`)
      .filter((x) => !r.performance!.benchmarks.some((b) => b.weights.some((w) => `"${w.ticker}"` === x)));
    const { householdId, householdName } = plan.activity!.report.header;
    const secrets = [...accounts.flatMap((x) => [x.id, x.name, x.accountNumber]), ...symbols, householdId, householdName].filter((x): x is string => Boolean(x));
    expect(secrets.length).toBeGreaterThan(accounts.length * 3);
    expect(secrets.filter((x) => text.includes(x)).length).toBe(0);
  });

  it("agrees with Wealthfolio's own holdings, for cash and units in every account", async () => {
    const expected = replay(plan.normalized!.activities);
    const accounts = await host.accounts.getAll();
    const differences = async () => {
      const found: string[] = [];
      for (const report of plan.activity!.report.accounts) {
        const holdings = await host.holdings(accounts.find((a) => a.accountNumber === report.accountId)!.id);
        const cash = holdings.filter((h) => h.type === "cash").reduce((s, h) => s.plus(h.quantity), new Decimal(0));
        if (!cash.eq(report.closingCash)) found.push(`${report.accountId} cash ${cash} instead of ${report.closingCash}`);
        const units = new Map([...(expected.units.get(report.accountId) ?? [])].filter(([, u]) => !u.isZero()));
        for (const h of holdings.filter((x) => x.type === "security")) {
          const key = `${h.symbol!.replace(/\.(TO|NE)$/, "")}@${["XTSE", "NEOE"].includes(h.mic!) ? "CA" : "US"}`;
          if (!units.get(key)?.eq(h.quantity)) found.push(`${report.accountId} ${key} ${h.quantity} instead of ${units.get(key) ?? 0}`);
          units.delete(key);
        }
        for (const [key, u] of units) found.push(`${report.accountId} ${key} missing, expected ${u}`);
      }
      return found;
    };
    // Wealthfolio recalculates holdings in the background after an import.
    await expect.poll(differences, { timeout: 40_000, interval: 1_000 }).toEqual([]);
  });

  // Needs market prices, so it runs only on real reports and a server that can reach a price provider.
  it.skipIf(!dir || !process.env.NDEX_LIVE_PRICES)("rebuilds every month-end NDEX reported", async () => {
    const compared = async () => (await checkValuation(host)).months.filter((m) => m.status === "incomplete").map((m) => `${m.period}: ${m.missing.join("; ")}`);
    await expect.poll(compared, { timeout: 50_000, interval: 3_000 }).toEqual([]);
    const { months, position, prices, rateSource, warnings } = await checkValuation(host);
    console.log(months.map((m) => `${m.date} ${m.status} ${m.differencePct}%`).join("\n"),
      `\nprices that disagree: ${prices.filter((p) => p.status !== "agrees").map((p) => p.security).join(", ") || "none"}`);
    expect([rateSource, warnings]).toEqual(["Bank of Canada", []]);
    expect(position!.atReportPrices).toBe(position!.reported);
    // Half a percent is about twice the gap between NDEX's printed prices and market closes.
    for (const m of months) expect(Math.abs(Number(m.differencePct)), m.period).toBeLessThan(0.5);
  });

  it.skipIf(!dir || !process.env.NDEX_LIVE_PRICES)("calculates returns that agree with NDEX and with Wealthfolio, and simulates every benchmark", async () => {
    const r = await calculatePerformance(host);
    console.log(r.periods.map((p) => `${p.label}: NDEX ${p.ndexAfterFees} own ${p.ownAfterFees}`).join("\n"));
    // NDEX's own formula has to give NDEX's figures, or the comparison means nothing.
    for (const m of r.months) expect(Math.abs(Number(m.method) - Number(m.ndex)), `${m.month} method`).toBeLessThanOrEqual(0.011);
    for (const p of r.periods) expect(Math.abs(Number(p.methodBeforeFees) - Number(p.ndexBeforeFees)), `${p.label} method`).toBeLessThanOrEqual(0.021);
    for (const m of r.months) expect(Math.abs(Number(m.difference)), m.month).toBeLessThan(0.25);
    const theirs = await host.ownReturns(r.from, r.to);
    expect(Math.abs(Number(r.own.xirr) - theirs.moneyWeighted)).toBeLessThan(0.25);
    expect(Math.abs(Number(r.own.twrAnnual) - theirs.timeWeighted)).toBeLessThan(0.25);
    expect(r.benchmarks.map((b) => b.problem)).toEqual(r.benchmarks.map(() => null));
  });

  it("projects from Wealthfolio's own account values", async () => {
    // Owners are made up here: only the arithmetic is under test.
    const accounts = await host.accounts.getAll();
    const values = async () => (await readHousehold(host)).accounts.filter((a) => a.value === null).map((a) => a.name);
    if (process.env.NDEX_LIVE_PRICES) await expect.poll(values, { timeout: 40_000, interval: 2_000 }).toEqual([]);
    const before = await host.activities.getAll();
    const start = new Date().toISOString().slice(0, 7);
    await savePlan(host, full({ birthMonth: "1980-01", spouseBirthMonth: "", houseAsOf: start, saleMonth: "2060-01", lumpSums: [], renewalMonth: "2031-01",
      owners: Object.fromEntries(accounts.map((a) => [a.id, "Personal" as const])) }));
    const household = await readHousehold(host);
    expect(household.plan.owners[accounts[0]!.id]).toBe("Personal");
    if (household.accounts.every((a) => a.value !== null)) {
      const r = calculateRetirement(household);
      const total = household.accounts.reduce((s, a) => s.plus(a.value!), new Decimal(0));
      expect(r.wealth.total).toBe(total.toFixed(2));
      expect(r.netWorth).toBe(total.plus(r.home).minus(r.mortgage).toFixed(2));
      if (process.env.NDEX_LIVE_PRICES) {
        const own = (await calculatePerformance(host)).own.finalValue;
        console.log(`Wealthfolio ${r.wealth.total} on ${household.valuedOn}, this add-on ${own}`);
        expect(total.div(own).minus(1).abs().toNumber()).toBeLessThan(0.02);
      }
    }
    expect(await host.activities.getAll()).toEqual(before);
  });

  it("finds nothing new, and no edits, in the same reports", async () => {
    const again = await planImport(host, documents);
    expect(again).toMatchObject({ toCreate: [], toReplace: [], snapshots: [], blockers: [], alreadyPresent: plan.toCreate.length });
    expect(again.diagnostics.filter((d) => ["EDITED", "OTHER_ACTIVITIES", "COST_METHOD"].includes(d.code))).toEqual([]);
  });

  it("undoes the import completely", async () => {
    await undoImport(host, (await listBatches(host))[0]!.id);
    expect(await host.activities.getAll()).toEqual([]);
  });

  // The gains reports of an invented household come after its first import. Wealthfolio still has the old transfers when it checks the new ones.
  it("replaces transfers that had no book cost, uses the cost, and puts them back", async () => {
    const read = async (pdf: Promise<Uint8Array>) => parseDocument("a.pdf", await pdf);
    const first = await read(activityPdf(inYear(2025, activity())));
    const all = [first, await read(realizedPdf(inYear(2025, sales()), "From January 1, 2025 to February 28, 2025")), await read(unrealizedPdf(holdings(), "February 28, 2025"))];
    const save = async (...documents: ParsedDocument[]) => commitImport(host, await planImport(host, documents));
    /** What Wealthfolio itself calculates for the units that arrived. It does so in the background. */
    const accounts = async () => (await host.accounts.getAll()).filter((a) => ["9ZZ1D", "9ZZ1F"].includes(a.accountNumber ?? ""));
    const costs = async () => (await Promise.all((await accounts()).map((a) => host.holdings(a.id)))).flat()
      .filter((h) => ["CLF", "EWL"].includes(h.symbol?.replace(/\.TO$/, "") ?? "")).map((h) => `${h.symbol!.replace(/\.TO$/, "")} ${h.currency} ${new Decimal(h.quantity)}: ${new Decimal(h.cost ?? 0).toFixed(2)}`).sort();
    const essence = async () => (await Promise.all((await host.activities.getAll()).map(async (a) => {
      const pair = a.activityType.startsWith("TRANSFER") && await host.activities.getTransferPair(a.id);
      return [a.accountId, a.date, a.activityType, a.assetSymbol, a.quantity, a.unitPrice, a.amount, a.comment, pair && `${pair.transferOut.accountId} to ${pair.transferIn.accountId}`].join("|");
    }))).sort();

    expect((await save(first)).batch).toMatchObject({ problems: [], replaced: 0 });
    await expect.poll(costs, { timeout: 40_000, interval: 1_000 }).toEqual(["CLF CAD 60: 0.00", "CLF USD 10: 0.00", "EWL USD 20: 1000.00"]);
    const before = await essence();

    const { batch, verified } = await save(...all);
    expect([verified, batch]).toMatchObject([true, { problems: [], imported: 2, replaced: 2 }]);
    await expect.poll(costs, { timeout: 40_000, interval: 1_000 }).toEqual(["CLF CAD 60: 1000.00", "CLF USD 10: 714.29", "EWL USD 20: 1000.00"]);
    expect((await essence()).filter((a) => !before.includes(a))).toHaveLength(2);
    expect(await planImport(host, all)).toMatchObject({ toCreate: [], toReplace: [], blockers: [] });

    await undoImport(host, batch.id);
    expect(await essence()).toEqual(before);
    await undoImport(host, (await listBatches(host)).filter((b) => b.status === "complete").at(-1)!.id);
    expect(await host.activities.getAll()).toEqual([]);
  });

  // An invented household again: equal amounts on one day, in accounts of its own, units that change to another listing, and a split.
  it("follows Wealthfolio's rules for transfers and accounts that you change there", async () => {
    const day = "2030/01/20";
    const cash = (amount: string, description: string, code: string): Row => [day, day, "", description, code, "", amount];
    const units = (code: string, quantity: string, amount: string): Row => [day, day, "TD", "TORONTO DOMINION BANK", code, quantity, amount];
    const pdf = await activityPdf(activity({ accounts: [
      account("9ZZ7D", "Cash-D", "CAD", [cash("100.00", "CASH TRANSFER", "TFR-IN")]),
      account("9ZZ8D", "Cash-D", "CAD", [["2030/01/10", "2030/01/10", "TD", "TORONTO DOMINION BANK", "BUY", "31", "-50.00"],
        cash("200.00", "EFT", "ETIN"), cash("-100.00", "CASH TRANSFER", "TFROUT"), units("SPLIT", "15", "0.00")]),
      account("9ZZ5D", "Cash-D", "CAD", [cash("200.00", "EFT", "ETIN"), cash("-100.00", "CONT TO TFSA 9-ZZ6-N", "TO-TFS"), units("BUY", "10", "-50.00"), units("TFROUT", "-10", "0.00")]),
      account("9ZZ5F", "Cash USD-F", "USD", [units("TFR-IN", "10", "0.00")]),
      account("9ZZ6D", "Cash-D", "CAD", [cash("200.00", "EFT", "ETIN"), cash("-100.00", "CONT TO TFSA 9-ZZ5-N", "TO-TFS")]),
      account("9ZZ5N", "TFSA-N", "CAD", [cash("100.00", "CONTRIBUTION", "CONT")]), account("9ZZ6N", "TFSA-N", "CAD", [cash("100.00", "CONTRIBUTION", "CONT")]),
    ] }));
    const invented = [await parseDocument("a.pdf", pdf)];
    const { batch, verified } = await commitImport(host, await planImport(host, invented));
    expect([verified, batch.problems]).toEqual([true, []]);

    // Every transfer is linked as NDEX states it, and the outside money to nothing.
    const accounts = await host.accounts.getAll();
    const byNumber = (number: string) => accounts.find((a) => a.accountNumber === number)!;
    const only = async (number: string, type: string, ofUnits = false) =>
      (await host.activities.getAll(byNumber(number).id)).find((a) => a.activityType === type && Boolean(a.assetSymbol) === ofUnits)!.id;
    const outside = await only("9ZZ7D", "TRANSFER_IN");
    for (const [from, to] of [["9ZZ5D", "9ZZ6N"], ["9ZZ6D", "9ZZ5N"]] as const)
      expect((await host.activities.getTransferPair(await only(from, "TRANSFER_OUT")))?.transferIn.id).toBe(await only(to, "TRANSFER_IN"));
    for (const id of [outside, await only("9ZZ8D", "TRANSFER_OUT")]) expect(await host.activities.getTransferPair(id)).toBeNull();
    // Units that change to the other country's listing are two securities there, which it does not link.
    const [leaves, arrives] = [await only("9ZZ5D", "TRANSFER_OUT", true), await only("9ZZ5F", "TRANSFER_IN", true)];
    expect(await host.activities.getTransferPair(leaves)).toBeNull();
    await expect(host.activities.linkTransfer(leaves, arrives)).rejects.toThrow("400");

    // An edit that changes cash, or moves an activity, stops the next import. Taking it back is enough.
    const deposit = { id: await only("9ZZ5D", "DEPOSIT"), accountId: byNumber("9ZZ5D").id, activityType: "DEPOSIT", activityDate: "2030-01-20", amount: "200", currency: "CAD" };
    const blockersAfter = async (edit: object) => { await host.call("PUT", "/activities", { ...deposit, ...edit }); return (await planImport(host, invented)).blockers; };
    expect(await blockersAfter({ amount: "250" })).toEqual([expect.stringMatching(/9ZZ5D has cash of 100 instead of 50.*9ZZ5D 2030-01-20 deposit 250 \(amount was 200, is now 250\)$/)]);
    expect(await blockersAfter({ accountId: byNumber("9ZZ6D").id })).toEqual([expect.stringMatching(/moved to another account .* Move them back first: 9ZZ5D 2030-01-20 deposit 200$/)]);
    expect(await blockersAfter({})).toEqual([]);

    // An archived account cannot be read, so nothing is imported or undone. A changed number does no harm.
    const change = (a: object) => host.call("PUT", `/accounts/${byNumber("9ZZ5N").id}`, { ...byNumber("9ZZ5N"), ...a });
    await change({ isArchived: true });
    expect((await planImport(host, invented)).blockers).toEqual([expect.stringContaining("NDEX account 9ZZ5N is archived or deleted")]);
    await expect(undoImport(host, batch.id)).rejects.toThrow("Restore it in Wealthfolio's settings first");
    await change({ isArchived: false, accountNumber: "TFSA" });
    const again = await planImport(host, invented);
    expect(again).toMatchObject({ blockers: [], toCreate: [], toReplace: [], alreadyPresent: 14 });
    // Not even the split counts as edited, although its ratio has no end.
    expect(again.diagnostics.filter((d) => d.code === "EDITED")).toEqual([]);

    // Wealthfolio would delete both sides of a transfer, so an undo stops while one of them is yours.
    const own = await host.accounts.create({ name: "Old broker", accountType: "SECURITIES", currency: "CAD", isDefault: false, isActive: true, isArchived: false, trackingMode: "TRANSACTIONS" } as never);
    const { id: yours } = await host.call<{ id: string }>("POST", "/activities", { accountId: own.id, activityType: "TRANSFER_OUT", activityDate: "2030-01-19", amount: "100", currency: "CAD" });
    await host.activities.linkTransfer(outside, yours);
    await expect(undoImport(host, batch.id)).rejects.toThrow("Some of its transfers are linked to activities that it did not import");
    await host.activities.unlinkTransfer(outside, yours);
    await undoImport(host, batch.id);
    expect((await host.activities.getAll()).map((a) => a.id)).toEqual([yours]);
  });
});
