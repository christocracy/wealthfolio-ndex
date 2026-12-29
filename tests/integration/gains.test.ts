/** Book costs that only NDEX's gains reports show, and what those reports are compared with. */
import { beforeEach, describe, expect, it } from "vitest";
import { parseDocument } from "../../src/ingestion/parse-document";
import type { ParsedDocument } from "../../src/ingestion/types";
import { readBatch } from "../../src/persistence/batches";
import { commitImport, planImport, undoImport, type ImportPlan } from "../../src/persistence/import-service";
import { passed } from "../../src/reconciliation/reconcile";
import { dyingHost } from "../support/cut-off";
import { FakeHost } from "../support/fake-host";
import {
  activityPdf, onePdf, otherPdf, positionPdf, realizedPdf, unrealizedPdf, type AccountSpec, type ActivitySpec, type HoldingLine, type Row, type SaleLine,
} from "../support/ndex-pdf";
import { account, accounts, activity, holdings, positions, sales } from "../support/scenario";

let host: FakeHost;
let tick = 0;
beforeEach(() => { host = new FakeHost(); });
const read = async (pdf: Promise<Uint8Array>) => parseDocument("a.pdf", await pdf);
const report = (over: Partial<ActivitySpec> = {}) => read(activityPdf(activity(over)));
const gains = async () => [await read(realizedPdf(sales())), await read(unrealizedPdf(holdings()))];
const now = () => new Date(Date.UTC(2030, 2, 1, 0, 0, tick++));
const save = async (...documents: ParsedDocument[]) => commitImport(host, await planImport(host, documents), undefined, now());
/** Transfers of securities that arrived from outside, with the price per unit that Wealthfolio has. */
const costs = () => Object.fromEntries(host.rows.filter((r) => r.activityType === "TRANSFER_IN" && r.assetId).map((r) => [r.assetId, r.unitPrice]));
const group = (plan: ImportPlan, id: string) => plan.reconciliation!.groups.find((g) => g.id === id);
const messages = (plan: ImportPlan, code: string) => plan.diagnostics.filter((d) => d.code === code).map((d) => d.message);
const KNOWN = { "CLF|CAD": "16.6667", "CLF|USD": "71.429", "EWL|USD": "50" };
const WITHOUT = { "CLF|CAD": null, "CLF|USD": null, "EWL|USD": "50" };
const DROP_ALL = 'Choose Cancel. Export all of these reports again, together with NDEX\'s Realized and Unrealized Gain and Loss Reports. Start the activity report and the realized gains on 2030-01-01, and leave their end on "Current Date"';
const NOT_YET = "NDEX's gains reports do not settle it yet, but later ones may. If you know what one unit had cost, enter it after the import, under Cost Basis in Wealthfolio";
/** The end of the notice about costs that are missing. */
const advice = (plan: ImportPlan) => messages(plan, "MISSING_COST").map((m) => m.split("so gains are overstated. ")[1]);

// ---- One account that got 100 units of an invented security, and sold 40 of them. ----

const D = "2030/01/02";
const GOLD = ["ABX", "INVENTED GOLD CORP"] as const;
const arrived: Row = [D, D, ...GOLD, "TFR-IN", "100", "0.00"];
const sold: Row = ["2030/01/10", "2030/01/11", ...GOLD, "SELL", "-40", "500.00"];
const bought: Row = ["2030/02/10", "2030/02/11", ...GOLD, "BUY", "10", "-150.00"];
const january = { end: "January 31, 2030", closingDate: "2030/01/31" };
const inD = (rows: Row[], opening?: string): AccountSpec => account("9ZZ1D", "Cash-D", "CAD", rows, opening);
const own = (rows: Row[], over: Partial<ActivitySpec> = {}, opening?: string) => report({ accounts: [inD(rows, opening)], ...over });
/** What the 40 units had cost, or whatever else was sold. */
const realized = (book: string | SaleLine[], period?: string) =>
  read(realizedPdf([{ id: "9ZZ1D", label: "Cash-D", lines: typeof book === "string" ? [["2030/01/11", GOLD[1], "-40", "500.00", "", book]] : book }], period));
/** What the 60 units that are left had cost. */
const unrealized = (book: string | HoldingLine[], asAt?: string) =>
  read(unrealizedPdf([{ id: "9ZZ1D", label: "Cash-D", lines: typeof book === "string" ? [[...GOLD, "60", "1.0000", book, "900.00"]] : book }], asAt));
const transfer = () => host.rows.find((r) => r.activityType === "TRANSFER_IN")!;
const unchanged = { toCreate: [], toReplace: [], blockers: [] };

it("imports every report from one PDF, with the costs that only the gains reports show", async () => {
  const all = await onePdf(await otherPdf(), await activityPdf(activity()), await realizedPdf(sales()), await unrealizedPdf(holdings()), await positionPdf("February 28, 2030", "1.4000", positions()));
  const plan = await planImport(host, [await parseDocument("all.pdf", all)]);
  expect([plan.blockers, plan.reconciliation!.skipped, messages(plan, "MISSING_COST")]).toEqual([[], [], []]);
  expect(messages(plan, "DERIVED_COST")).toEqual([expect.stringMatching(/does not show the cost of 2 transfers of securities\. NDEX's gains reports do/)]);
  const { checks } = group(plan, "book-cost")!;
  expect(checks.map((c) => c.label)).toEqual([
    "CLF in Cash-D (9ZZ1D), sold 2030-01-03", "ZCS in Cash-D (9ZZ1D), sold 2030-01-20", "CLF in Cash-D (9ZZ1D), still held", "ZCS in Cash-D (9ZZ1D), still held",
    "CLF in Cash USD-F (9ZZ1F), still held", "XLB in Cash USD-F (9ZZ1F), still held", "EWL in Cash USD-F (9ZZ1F), still held", "VCIT in RRSP-M (9ZZ1M), still held",
  ]);
  expect(checks.filter((c) => Math.abs(Number(c.difference)) > 0.01)).toEqual([]);
  expect(group(plan, "holdings")!.checks.filter((c) => !c.exact)).toEqual([]);
  const { batch, verified } = await commitImport(host, plan);
  expect([verified, costs()]).toEqual([true, KNOWN]);
  // Traceable to the page. The reports themselves are not kept.
  const stored = host.rows.find((r) => r.assetId === "CLF|USD" && r.activityType === "TRANSFER_IN")!.metadata as any;
  expect(stored.addons["ndex-importer"]).toMatchObject({ flags: ["DERIVED_COST"], costSource: { report: "unrealized-gains", sha256: plan.documents[0]!.sha256, page: expect.any(Number) } });
  expect((await readBatch(host, batch.id))!.documents.map((d) => d.kind)).toEqual(["activity", "realized-gains", "unrealized-gains", "position"]);
  expect([...host.kv.keys()].filter((k) => k.startsWith("report."))).toEqual(["report.position.2030-02-28"]);
});

describe("costs that come after the import", () => {
  it("are filled in when the same activity report is dropped again with the gains reports, and an undo takes them out", async () => {
    const first = await report();
    const alone = await planImport(host, [first]);
    expect(messages(alone, "MISSING_COST")).toEqual([
      `There is no book cost for 2 transfers of securities. Wealthfolio counts those units as costing nothing, so gains are overstated. ${DROP_ALL}`,
    ]);
    await save(first);
    expect(costs()).toEqual(WITHOUT);
    host.rows.find((r) => r.assetId === "CLF|CAD" && r.activityType === "TRANSFER_IN")!.comment = "From my old broker";
    const before = structuredClone(host.rows);

    const { batch, verified } = await save(first, ...await gains());
    expect([verified, batch.imported, batch.replaced, costs()]).toEqual([true, 2, 2, KNOWN]);
    expect(host.rows.find((r) => r.assetId === "CLF|CAD" && r.activityType === "TRANSFER_IN")!.comment).toBe("From my old broker");
    // Every later import keeps them, with or without the gains reports.
    for (const documents of [[first], [first, ...await gains()]]) {
      const again = await planImport(host, documents);
      expect([again.toCreate, again.toReplace, again.blockers, messages(again, "MISSING_COST")]).toEqual([[], [], [], []]);
    }
    await undoImport(host, batch.id);
    const essence = (rows: typeof before) => rows.map((r) => [r.sourceRecordId, r.activityType, r.quantity, r.unitPrice, r.amount, r.comment, Boolean(r.group)].join("|")).sort();
    expect(essence(host.rows)).toEqual(essence(before));
  });

  it("are asked for again by the next month's report, for all transfers that still have none", async () => {
    await save(await report());
    const next = await planImport(host, [await report({ end: "March 31, 2030", closingDate: "2030/03/31" })]);
    expect(messages(next, "MISSING_COST")).toEqual([expect.stringMatching(/for 2 transfers of securities\. .* on 2030-01-01, and leave their end on "Current Date"$/)]);
  });

  it.each([["before", false], ["right after", true]])("keep your note when the import is cut off %s the new activities are saved, and then finished", async (_, lost) => {
    const all = [await own([arrived, sold]), await realized("400.00"), await unrealized("600.00")];
    await save(all[0]!);
    transfer().comment = "From my old broker";
    await expect(commitImport(dyingHost(host, "import", lost).host, await planImport(host, all), undefined, now())).rejects.toThrow("PROFILE_LOCKED");
    expect(host.rows).toHaveLength(lost ? 2 : 1);
    expect((await save(...all)).verified).toBe(true);
    expect(transfer()).toMatchObject({ unitPrice: "10", comment: "From my old broker" });
  });

  it("leave the units on the exchange that you picked for them, and so does every later purchase", async () => {
    await save(await own([arrived, sold]));
    expect(transfer().exchangeMic).toBe("XTSE");
    for (const r of host.rows) r.exchangeMic = "NEOE";
    const more = [await own([arrived, sold, bought]), await realized("400.00"), await unrealized([[...GOLD, "70", "10.7143", "750.00", "900.00"]])];
    expect((await save(...more)).batch).toMatchObject({ imported: 2, replaced: 1 });
    expect(host.rows.map((r) => [r.activityType, r.exchangeMic]).sort()).toEqual([["BUY", "NEOE"], ["SELL", "NEOE"], ["TRANSFER_IN", "NEOE"]]);
    // Wealthfolio is not asked where a security is listed that it has already.
    expect(host.lookups).toEqual([]);
    // The exchange of another ticker, which you gave the same units, is not one of theirs.
    for (const r of host.rows) Object.assign(r, { assetSymbol: "VFV", assetId: "VFV|CAD" });
    const later: Row = ["2030/02/20", "2030/02/21", ...GOLD, "BUY", "5", "-60.00"];
    expect((await planImport(host, [await own([arrived, sold, bought, later])])).listings).toEqual(new Map());
  });

  it("leave a transfer alone that you linked to another account of yours, whose cost Wealthfolio uses", async () => {
    const all = [await own([arrived, sold]), await realized("400.00"), await unrealized("600.00")];
    await save(all[0]!);
    host.rows.push({ ...transfer(), id: "own", accountId: "elsewhere", activityType: "TRANSFER_OUT", sourceRecordId: undefined } as never);
    await host.activities.linkTransfer(transfer().id, "own");
    for (const documents of [all, all.slice(0, 1)]) {
      const plan = await planImport(host, documents);
      expect([plan, messages(plan, "MISSING_COST")]).toMatchObject([unchanged, []]);
    }
  });

  it("do not turn a transfer between your accounts into one from outside, when a report shows only one of the two", async () => {
    const into = account("9ZZ1F", "Cash-F", "CAD", [[D, D, ...GOLD, "TFR-IN", "100", "0.00"]]);
    await save(await report({ accounts: [inD([["2030/01/01", "2030/01/01", ...GOLD, "BUY", "100", "-1,000.00"], [D, D, ...GOLD, "TFROUT", "-100", "0.00"]]), into] }));
    const inF = <T>(lines: T[]) => [{ id: "9ZZ1F", label: "Cash-F", lines }];
    const alone = [await report({ accounts: [into] }), await read(realizedPdf(inF<SaleLine>([]))), await read(unrealizedPdf(inF<HoldingLine>([[...GOLD, "100", "10.0000", "1,000.00", "900.00"]])))];
    const plan = await planImport(host, alone);
    expect(plan.normalized!.activities).toMatchObject([{ flow: "external", flags: ["DERIVED_COST"] }]);
    expect(plan).toMatchObject(unchanged);
  });

  it.each([["with", true], ["without", false]])("stay when the other side of a transfer turns up in an account in the other currency, in a report %s the gains reports", async (_, again) => {
    const into = account("9ZZ1F", "Cash USD-F", "USD", [[D, D, ...GOLD, "TFR-IN", "100", "0.00"]]);
    const from = inD([["2030/01/01", "2030/01/01", ...GOLD, "BUY", "100", "-1,400.00"], [D, D, ...GOLD, "TFROUT", "-100", "0.00"]]);
    const inF = <T>(lines: T[]) => [{ id: "9ZZ1F", label: "Cash USD-F", currency: "USD" as const, lines }];
    const both = async () => [await read(realizedPdf(inF<SaleLine>([]))), await read(unrealizedPdf(inF<HoldingLine>([[...GOLD, "100", "10.0000", "1,000.00", "900.00"]])))];
    await save(await report({ accounts: [into] }), ...await both());
    const [arrival] = host.rows;
    expect(arrival!.unitPrice).toBe("10");
    const plan = await planImport(host, [await report({ accounts: [from, into] }), ...(again ? await both() : [])]);
    expect([plan.toReplace.map((s) => s.details.id), messages(plan, "MISSING_COST")]).toEqual([[arrival!.id], []]);
    expect((await commitImport(host, plan, undefined, now())).verified).toBe(true);
    expect(transfer()).toMatchObject({ unitPrice: "10", metadata: { addons: { "ndex-importer": { flow: "internal", flags: ["DERIVED_COST"], costSource: { report: "unrealized-gains" } } } } });
  });

  it("leave one that you entered yourself, and use it in the comparison", async () => {
    await save(await report());
    const mine = host.rows.find((r) => r.assetId === "CLF|USD" && r.activityType === "TRANSFER_IN")!;
    mine.unitPrice = "80";
    const plan = await planImport(host, [await report(), ...await gains()]);
    expect(plan.toCreate.map((a) => a.security)).toEqual([{ symbol: "CLF", venue: "CA" }]);
    expect(group(plan, "book-cost")!.checks.filter((c) => !c.ok).map((c) => [c.label, c.expected, c.actual])).toEqual([["CLF in Cash USD-F (9ZZ1F), still held", "714.29", "800"]]);
    // It is only a comparison.
    expect([passed(group(plan, "book-cost")!), plan.reconciliation!.ok, plan.blockers]).toEqual([true, true, []]);
    expect((await save(await report(), ...await gains())).verified).toBe(true);
    expect(costs()).toEqual({ ...KNOWN, "CLF|USD": "80" });
  });

  it("give way to one that NDEX prints in its activity report later, but not the other way round", async () => {
    const day = "2030/01/02";
    const printed = accounts().map((a) => (a.id === "9ZZ1D" ? account(a.id, a.label, "CAD", [...a.rows, [day, day, "CLF", "ISHARES 1-5Y LAD GOV BD", "COST", "-100", "1,666.67"], [day, day, "CLF", "ISHARES 1-5Y LAD GOV BD", "COST", "100", "-1,700.00"],
      [day, day, "", "STARTUP COST ADJUSTMENT", "COST", "", "33.33"]] as Row[]) : a));
    await save(await report(), ...await gains());
    expect((await save(await report({ accounts: printed }), ...await gains())).batch).toMatchObject({ replaced: 1, problems: [] });
    expect(costs()).toEqual({ ...KNOWN, "CLF|CAD": "17" });
    expect(await planImport(host, [await report(), ...await gains()])).toMatchObject({ toCreate: [], toReplace: [], blockers: [] });
  });
});

describe("a cost that NDEX corrects later", () => {
  it("takes the place of one worked out before, but older reports never bring that one back", async () => {
    const [first, second] = [
      [await own([arrived, sold]), await realized("400.00"), await unrealized("600.00")], [await own([arrived, sold]), await realized("440.00"), await unrealized("660.00")],
    ];
    await save(...first);
    expect(transfer().unitPrice).toBe("10");
    transfer().comment = "From my old broker";
    expect((await save(...second)).batch).toMatchObject({ imported: 1, replaced: 1, problems: [] });
    expect(transfer()).toMatchObject({ unitPrice: "11", comment: "From my old broker" });
    for (const documents of [first, second, [second[0]!, ...first.slice(1)]]) expect(await planImport(host, documents)).toMatchObject(unchanged);
    // Your own always stays.
    transfer().unitPrice = "12";
    const third = await planImport(host, [await own([arrived, sold]), await realized("400.00"), await unrealized("600.00")]);
    expect([third, messages(third, "EDITED").length]).toMatchObject([unchanged, 1]);
  });

  it("stays as it is while the figures of the next month still agree with it", async () => {
    // Within a cent of the sale, but the larger figure gives it more exactly.
    await save(await own([arrived, sold], january), await realized("400.01", "From January 1, 2030 to January 31, 2030"), await unrealized("600.01", "January 31, 2030"));
    const price = transfer().unitPrice;
    const next = [await own([arrived, sold, ["2030/02/20", "2030/02/21", ...GOLD, "SELL", "-60", "700.00"]]),
      await realized([["2030/01/11", GOLD[1], "-40", "500.00", "", "400.00"], ["2030/02/21", GOLD[1], "-60", "700.00", "", "600.02"]]), await unrealized([])];
    const plan = await planImport(host, next);
    expect([plan.toReplace, plan.toCreate.map((a) => a.type), group(plan, "book-cost")!.checks.every((c) => c.ok)]).toEqual([[], ["SELL"], true]);
    expect(transfer().unitPrice).toBe(price);
  });

  it("comes with the next gains reports, when its import was cut off and then finished without them", async () => {
    const [first, second] = [
      [await own([arrived, sold]), await realized("400.00"), await unrealized("600.00")], [await own([arrived, sold]), await realized("440.00"), await unrealized("660.00")],
    ];
    await save(...first);
    await expect(commitImport(dyingHost(host, "saveMany", true).host, await planImport(host, second), undefined, now())).rejects.toThrow("PROFILE_LOCKED");
    expect(transfer()).toBeUndefined();
    await save(second[0]!);
    expect(transfer().unitPrice).toBe("10");
    expect((await save(...second)).batch).toMatchObject({ replaced: 1, problems: [] });
    expect(transfer().unitPrice).toBe("11");
    for (const documents of [first, second, [second[0]!]]) expect(await planImport(host, documents)).toMatchObject(unchanged);
  });

  const corrects = (from: string, to: string): Row[] => [[D, D, ...GOLD, "COST", "-100", from], [D, D, ...GOLD, "COST", "100", `-${to}`], [D, D, "", "COST ADJUSTMENT", "COST", "", "1,000.00"]];
  const [once, twice] = [[arrived, ...corrects("4,000.00", "5,000.00")], [arrived, ...corrects("4,000.00", "5,000.00"), ...corrects("5,000.00", "6,000.00")]];

  it("counts from the report that ends later, even if NDEX printed that one first", async () => {
    const [shorter, longer] = [await own(once, january), await own(twice)];
    shorter.sections[0]!.header.createdOn = "2030-03-02T09:00:00";
    longer.sections[0]!.header.createdOn = "2030-03-01T09:00:00";
    await save(shorter);
    expect(transfer().unitPrice).toBe("50");
    expect((await save(longer)).batch).toMatchObject({ replaced: 1, problems: [] });
    expect(transfer().unitPrice).toBe("60");
    expect(await planImport(host, [shorter])).toMatchObject(unchanged);
  });

  it.each(["finished", "was cut off"])("counts when NDEX prints it in the activity report too, but a shorter one that lacks the correction takes nothing back, when that import %s", async (end) => {
    await save(await own(once, january));
    expect(transfer().unitPrice).toBe("50");
    if (end === "finished") expect((await save(await own(twice))).batch).toMatchObject({ replaced: 1, problems: [] });
    else await expect(commitImport(dyingHost(host, "import", true).host, await planImport(host, [await own(twice)]), undefined, now())).rejects.toThrow("PROFILE_LOCKED");
    expect(transfer().unitPrice).toBe("60");
    expect(await planImport(host, [await own(once, january)])).toMatchObject(unchanged);
  });
});

describe("gains reports", () => {
  it("can leave a cost open, and then you have to add it", async () => {
    // Nothing of the US CLF was sold, and here nobody holds it any more.
    const [mine, gone] = [holdings(), accounts().map((a) => (a.id === "9ZZ1F" ? account(a.id, a.label, a.currency, [...a.rows, ["2030/02/27", "2030/02/27", "CLF", "CLEVELAND-CLIFFS INC", "TFROUT", "-10", "0.00"]] as Row[]) : a))];
    mine[1]!.lines.shift();
    const plan = await planImport(host, [await report({ accounts: gone }), await read(realizedPdf(sales())), await read(unrealizedPdf(mine))]);
    expect(advice(plan)).toEqual([`${NOT_YET}: 9ZZ1F 2030-01-02 transfer in 10 CLF`]);
    expect(plan.blockers).toEqual([]);
  });

  it("are not asked for once more when they could not be read", async () => {
    const broken: ParsedDocument = { ...await realized("400.00"), sections: [], diagnostics: [{ severity: "warning", code: "UNREADABLE_REPORT", message: "…" }] };
    const plan = await planImport(host, [await own([arrived, sold]), broken]);
    expect(advice(plan)).toEqual([`${NOT_YET}: 9ZZ1D 2030-01-02 transfer in 100 ABX`]);
  });

  it("settle nothing when NDEX knew of more by the time it printed them", async () => {
    // It has a purchase that the activity report does not show yet.
    const plan = await planImport(host, [await own([arrived, sold]), await realized("400.00"), await unrealized([[...GOLD, "70", "10.7143", "750.00", "900.00"]])]);
    expect(plan).toMatchObject({ blockers: [], toCreate: [{ type: "TRANSFER_IN", flags: ["MISSING_COST"] }, { type: "SELL" }] });
    // The same days never show it, however often they are exported.
    expect(advice(plan)).toEqual([`${NOT_YET}: 9ZZ1D 2030-01-02 transfer in 100 ABX`]);
  });

  it("settle nothing when the realized gains start later, and the notice says from when to export", async () => {
    await save(await own([arrived], january));
    const more: Row[] = [["2030/02/05", "2030/02/05", ...GOLD, "TFR-IN", "50", "0.00"], ["2030/02/10", "2030/02/11", ...GOLD, "SELL", "-20", "500.00"]];
    const gainsOf = async (from: string) => [await realized([["2030/02/11", GOLD[1], "-20", "500.00", "", "300.00"]], `From ${from} 1, 2030 to February 28, 2030`),
      await unrealized([[...GOLD, "130", "15.0000", "1,950.00", "2,000.00"]])];
    const short = await planImport(host, [await own([arrived, ...more]), ...await gainsOf("February")]);
    expect([short.blockers, short.toCreate.filter((a) => a.type === "TRANSFER_IN").map((a) => a.flags), messages(short, "MISSING_COST")])
      .toEqual([[], [["MISSING_COST"]], [expect.stringMatching(/for 2 transfers of securities\./)]]);
    expect(messages(short, "MISSING_COST")[0]).toContain(DROP_ALL);
    // With all of them from the first day, nothing is left to ask for. But two transfers are in every figure.
    const whole = await planImport(host, [await own([arrived, ...more]), ...await gainsOf("January")]);
    expect(advice(whole)).toEqual([`${NOT_YET}: 9ZZ1D 2030-02-05 transfer in 50 ABX; 9ZZ1D 2030-01-02 transfer in 100 ABX`]);
  });

  it("add nothing without a Client Activity Report, or with an old one, and say so", async () => {
    const old = await report();
    const alone = await planImport(host, await gains());
    expect(alone).toMatchObject({ toCreate: [], snapshots: [], blockers: [], reconciliation: null });
    expect(messages(alone, "GAINS_ALONE")).toEqual([expect.stringMatching(/To use them, export all three again, and drop them in together$/)]);
    await save(await report());
    const late = await planImport(host, [old, ...await gains()]);
    expect([late.activity, messages(late, "GAINS_ALONE").length, messages(late, "OLDER_REPORT").length]).toEqual([null, 1, 1]);
  });

  it("have to be from the last day of the activity report, both of them", async () => {
    const [rows, late] = [[arrived, sold], "March 31, 2030"];
    const [both, sales2, units] = [
      [await realized("400.00"), await unrealized("600.00")],
      [await realized("400.00", `From January 1, 2030 to ${late}`), await unrealized("600.00")], [await realized("400.00"), await unrealized("600.00", late)],
    ];
    const outcome = async (documents: ParsedDocument[]) => {
      const plan = await planImport(host, [await own(rows), ...documents]);
      expect(plan.blockers).toEqual([]);
      return [plan.toCreate[0]!.unitPrice, group(plan, "holdings") !== undefined, plan.reconciliation!.skipped.slice(1), messages(plan, "MISSING_COST").map((m) => m.endsWith(DROP_ALL))];
    };
    expect(await outcome(both)).toEqual(["10", true, [], []]);
    expect(await outcome(sales2)).toEqual([undefined, true, ["Book cost of sales: the realized gains end 2030-03-31 but the activity report ends 2030-02-28"], [true]]);
    expect(await outcome(units)).toEqual([undefined, false, ["Units held by each account: the unrealized gains are dated 2030-03-31 but the activity report ends 2030-02-28"], [true]]);
    expect(await outcome(both.slice(0, 1))).toEqual([undefined, false, [], [true]]);
  });

  it("name the sales that the activity report does not show in the same way", async () => {
    // Two securities sold on the same terms cannot be told apart, because these reports print no ticker.
    const other = ["XYZ", "INVENTED SILVER CORP"] as const;
    const plan = await planImport(host, [await own([arrived, [D, D, ...other, "TFR-IN", "40", "0.00"], sold, ["2030/01/10", "2030/01/11", ...other, "SELL", "-40", "500.00"]]),
      await realized([["2030/01/11", GOLD[1], "-40", "500.00", "", "400.00"], ["2030/01/11", other[1], "-40", "500.00", "", "300.00"], ["2030/03/01", GOLD[1], "-5", "60.00", "", "50.00"]]), await unrealized("600.00")]);
    expect(plan.reconciliation!.skipped.slice(1)).toEqual(["Book cost of 2 sales in the realized gains: no single sale in the activity report has the same day, units and amount"]);
    expect(plan.toCreate.filter((a) => a.type === "TRANSFER_IN").map((a) => a.unitPrice)).toEqual(["10", undefined]);
  });

  it("show a difference without stopping the import", async () => {
    const other = holdings();
    other[0]!.lines[1] = ["ZCS", "BMO SHORT CORP BD INDX ETF", "900", "14.0035", "12,603.15", "12,600.00"];
    other[2]!.lines[0]![4] = "1,200.00";
    const plan = await planImport(host, [await report(), await read(unrealizedPdf(other))]);
    expect(plan).toMatchObject({ blockers: [], reconciliation: { ok: true } });
    expect(group(plan, "holdings")!.checks.filter((c) => !c.ok).map((c) => [c.label, c.expected, c.actual])).toEqual([["ZCS in Cash-D (9ZZ1D)", "900", "950"]]);
    expect(group(plan, "book-cost")!.checks.filter((c) => !c.ok).map((c) => [c.label, c.expected, c.actual])).toEqual([["VCIT in RRSP-M (9ZZ1M), still held", "1200", "1155"]]);
  });

  it("count as NDEX printed them last, when two cover the same days", async () => {
    const [first, last] = [[await realized("400.00"), await unrealized("600.00")], [await realized("440.00"), await unrealized("660.00")]];
    for (const documents of [[...first, ...last], [...last, ...first]])
      expect((await planImport(host, [await own([arrived, sold]), ...documents])).toCreate[0]).toMatchObject({ flags: ["DERIVED_COST"], unitPrice: "11" });
  });

  it("count from the first day on, when another one starts later", async () => {
    const [first, second]: SaleLine[] = [["2030/01/11", GOLD[1], "-40", "500.00", "", "400.00"], ["2030/02/11", GOLD[1], "-10", "150.00", "", "100.00"]];
    const [whole, late, units] = [await realized([first!, second!]), await realized([second!], "From February 1, 2030 to February 28, 2030"), await unrealized([[...GOLD, "50", "10.0000", "500.00", "900.00"]])];
    const activities = await own([arrived, sold, ["2030/02/10", "2030/02/11", ...GOLD, "SELL", "-10", "150.00"]]);
    for (const documents of [[whole, late], [late, whole]]) expect(group(await planImport(host, [activities, ...documents, units]), "book-cost")!.checks).toHaveLength(3);
  });

  // NDEX does not say how it marks the digits that it leaves out.
  it.each(["", "XX", "**", "00"])("stop the import when they show only the end of each account number, with %j in front", async (mark) => {
    const short = <T extends { id: string }>(accounts: T[]) => accounts.map((a) => ({ ...a, id: mark + a.id.slice(-3) }));
    const [full, cut] = [await gains(), [await read(realizedPdf(short(sales()))), await read(unrealizedPdf(short(holdings())))]];
    // Alone, the other one would pass for all there is.
    for (const both of [cut, [cut[0]!, full[1]!], [full[0]!, cut[1]!]])
      expect(await planImport(host, [await report(), ...both])).toMatchObject({ ...unchanged, blockers: [expect.stringMatching(/^This report shows only the end of each account number\./)], diagnostics: [] });
  });

  it("have to be from the same household as the activity report", async () => {
    const other = await realized("400.00");
    // The second one ends like the right one.
    for (const householdId of ["8XX-900", "8XX-100", "**900"]) {
      other.sections[0]!.header.householdId = householdId;
      expect((await planImport(host, [await own([arrived, sold]), other])).blockers).toEqual(["These reports belong to different households"]);
    }
  });
});
