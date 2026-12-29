import { beforeAll, describe, expect, it } from "vitest";
import { parseDocument } from "../../src/ingestion/parse-document";
import type { ActivityReport, PositionReport } from "../../src/ingestion/types";
import { normalize } from "../../src/normalization/normalize";
import { replay } from "../../src/reconciliation/ledger";
import { reconcile } from "../../src/reconciliation/reconcile";
import { activityPdf, positionPdf, type AccountSpec, type Row } from "../support/ndex-pdf";
import { account, accounts, activity, positions } from "../support/scenario";

const parse = async (specs: AccountSpec[]) =>
  (await parseDocument("a.pdf", await activityPdf(activity({ accounts: specs })))).sections[0] as ActivityReport;
const one = (...rows: Row[]) => parse([account("9ZZ1D", "Cash-D", "CAD", rows)]);

let report: ActivityReport;
let result: ReturnType<typeof normalize>;
beforeAll(async () => { report = await parse(accounts()); result = normalize(report); });
const only = (category: string) => result.activities.filter((a) => a.category === category);

describe("normalize", () => {
  it("accounts for every source row exactly once", () => {
    const ids = [
      ...result.activities.flatMap((a) => a.sources), ...result.memos.flatMap((m) => m.sources), ...result.unknown,
    ].map((s) => s.id);
    expect(ids).toHaveLength(report.accounts.reduce((n, a) => n + a.rows.length, 0));
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.unknown).toEqual([]);
  });

  it("keeps identical rows apart", () => {
    const resp = result.activities.filter((a) => a.accountId === "9ZZ1P" && a.category === "contribution");
    expect(resp.map((a) => a.amount)).toEqual(["2500", "2500"]);
    expect(resp[0]!.id).not.toBe(resp[1]!.id);
  });

  it("tells apart two securities that share a ticker", () => {
    const held = replay(result.activities).units;
    expect(held.get("9ZZ1D")!.get("CLF@CA")!.toString()).toBe("60");
    expect(held.get("9ZZ1F")!.get("CLF@US")!.toString()).toBe("10");
  });

  it("pairs internal movements and marks the rest external", () => {
    for (const category of ["currency-conversion", "contribution", "home-buyers-plan"]) {
      const legs = only(category).filter((a) => a.flow === "internal");
      expect(legs.map((l) => l.type).sort(), category).toEqual(["TRANSFER_IN", "TRANSFER_OUT"]);
      expect(legs[0]!.transferGroup).toBe(legs[1]!.transferGroup);
    }
    expect(only("contribution").filter((a) => a.flow === "external").map((a) => a.type)).toEqual(["DEPOSIT", "DEPOSIT", "DEPOSIT"]);
    expect(only("bank-transfer").map((a) => [a.type, a.flow])).toEqual([["WITHDRAWAL", "external"], ["DEPOSIT", "external"]]);
  });

  it("records a reinvested distribution as income and cost without cash", () => {
    expect(only("reinvested-distribution")).toMatchObject([{ type: "ADJUSTMENT", subtype: "NOTIONAL_DISTRIBUTION", amount: "25" }]);
    expect(only("distribution")).toEqual([]);
  });

  it("folds US withholding tax into its dividend", () => {
    expect(only("dividend")).toMatchObject([{ type: "DIVIDEND", amount: "17", tax: "3", security: { symbol: "XLB", venue: "US" } }]);
  });

  it("cancels a trade against its original and keeps the corrected one", () => {
    expect(result.memos.map((m) => m.reason)).toContain("Trade and its cancellation");
    expect(result.activities.filter((a) => a.type === "SELL" && a.security!.symbol === "ZCS")).toHaveLength(1);
  });

  it("cancels the one of two equal trades that settles on the same day", async () => {
    const buy = (settles: string, code = "BUY", units = "5", amount = "-70.00"): Row => ["2030/01/21", settles, "ZCS", "BMO SHORT CORP BD", code, units, amount];
    const r = normalize(await one(buy("2030/01/22"), buy("2030/01/23"), buy("2030/01/23", "CXLBUY", "-5", "70.00")));
    expect(r.activities.map((a) => a.sources[0]!.settlementDate)).toEqual(["2030-01-22"]);
  });

  it("pairs transfers, and gives them their book cost, by both of their dates", async () => {
    const moved = (settles: string, code: string, units: string): Row => ["2030/01/21", settles, "ZCS", "BMO SHORT CORP BD", code, units, "0.00"];
    const cost = (symbol: string, units: string, amount: string): Row => ["2030/01/21", "2030/01/22", symbol, "ISHARES MSCI SWISS ETF", "COST", units, amount];
    const { activities } = normalize(await parse([
      account("9ZZ1D", "Cash-D", "CAD", [moved("2030/01/22", "TFROUT", "-5"), moved("2030/01/21", "TFROUT", "-5")]),
      account("9ZZ1N", "TFSA-N", "CAD", [moved("2030/01/21", "TFR-IN", "5")]),
      account("9ZZ1M", "RRSP-M", "CAD", [
        ...["2030/01/21", "2030/01/22"].map((settles): Row => ["2030/01/21", settles, "EWL", "ISHARES MSCI SWISS ETF", "TFR-IN", "20", "0.00"]),
        cost("EWL", "-20", "950.00"), cost("EWL", "20", "-1,000.00"), cost("", "", "50.00")]),
    ]));
    expect(activities.map((a) => [a.accountId, a.sources[0]!.settlementDate, a.flow, a.unitPrice])).toEqual([
      ["9ZZ1D", "2030-01-22", "external", undefined], ["9ZZ1D", "2030-01-21", "internal", undefined], ["9ZZ1N", "2030-01-21", "internal", undefined],
      ["9ZZ1M", "2030-01-21", "external", undefined], ["9ZZ1M", "2030-01-22", "external", "50"]]);
  });

  it("turns split units into a ratio", () => {
    expect(only("split")).toMatchObject([{ type: "SPLIT", amount: "2" }]);
  });

  it("takes a transfer's cost only from the report", () => {
    const transfers = only("external-transfer").filter((a) => a.security);
    expect(transfers.find((t) => t.security!.symbol === "EWL")).toMatchObject({ unitPrice: "50", flags: [] });
    expect(transfers.filter((t) => t.flags.includes("MISSING_COST")).every((t) => t.unitPrice === undefined)).toBe(true);
  });

  it("gives equal transfers of one day the last costs that NDEX printed, one each", async () => {
    const day = "2030/01/21";
    const row = (code: string, units: string, amount = "0.00", symbol = "EWL"): Row => [day, day, symbol, "ISHARES MSCI SWISS ETF", code, units, amount];
    /** From nothing to these costs, one after the other. */
    const costs = (...totals: number[]) => totals.flatMap((to, i): Row[] => {
      const from = totals[i - 1] ?? 0;
      return [row("COST", "-20", `${from}.00`), row("COST", "20", `-${to}.00`), row("COST", "", `${to - from}.00`, "")];
    });
    const arrived = async (transfers: number, ...totals: number[]) => {
      const { activities, corrected } = normalize(await one(...Array.from({ length: transfers }, () => row("TFR-IN", "20")), ...costs(...totals)));
      return [activities.map((a) => a.unitPrice ?? a.flags.join()), [...corrected]];
    };
    expect(await arrived(2, 1000, 1700)).toEqual([["50", "85"], []]);
    // Nothing tells which of the two it is for, but one of them has it.
    expect(await arrived(2, 1000)).toEqual([["50", "MISSING_COST"], []]);
    expect(await arrived(1, 1000, 1700)).toEqual([["85"], []]);
    // A correction of units that did not arrive that day counts for no transfer, but it changes NDEX's average.
    expect(await arrived(0, 1000)).toEqual([[], ["EWL"]]);
  });

  it("never guesses an unknown code", async () => {
    const r = normalize(await one(["2030/01/02", "2030/01/02", "", "MYSTERY", "ZZ9", "", "12.00"]));
    expect(r.activities).toEqual([]);
    expect(r.unknown).toHaveLength(1);
    expect(r.diagnostics).toMatchObject([{ severity: "error", code: "UNKNOWN_CODE" }]);
  });

  it("stops on a cancellation whose trade is missing", async () => {
    const r = normalize(await one(["2030/01/02", "2030/01/02", "ZCS", "BMO", "CXLBUY", "-5", "70.00"]));
    expect(r.diagnostics.map((d) => d.code)).toContain("UNMATCHED_CANCELLATION");
  });

  it("warns when a transfer's other side is missing", async () => {
    const r = normalize(await one(["2030/01/02", "2030/01/02", "", "CAD/USD 9ZZ1F @ 1.4", "FX", "", "-14.00"]));
    expect(r.activities).toMatchObject([{ flow: "external", flags: ["UNPAIRED_TRANSFER"] }]);
  });

  it("does not link two equal transfers it cannot tell apart", async () => {
    const day = "2030/01/02";
    const r = normalize(await parse([
      account("9ZZ1N", "TFSA-N", "CAD", [[day, day, "", "WITHDRAWAL", "DEREG", "", "-10.00"]]),
      account("9ZZ1D", "Cash-D", "CAD", [[day, day, "", "RE: PLAN", "DEREG", "", "10.00"]]),
      account("9ZZ1G", "Cash-G", "CAD", [[day, day, "", "RE: PLAN", "DEREG", "", "10.00"]]),
    ]));
    expect(r.activities.every((a) => a.flags.includes("UNPAIRED_TRANSFER"))).toBe(true);
  });

  it("links equal transfers of one day only when it makes no difference which ones", async () => {
    const row = (what: string[], code: string, quantity: string, amount: string): Row => ["2030/01/02", "2030/01/02", what[0]!, what[1]!, code, quantity, amount];
    const [units, money] = [["ZCS", "BMO SHORT CORP BD"], ["", "TRANSFER"]];
    /** Letters are accounts, one for each equal transfer. Gives those that are linked. */
    const linked = async (sent: string, arrived: string, what = units, printed: Row[] = []) => {
      const move = (code: string, sign: string) => (what === units ? row(what, code, `${sign}5`, "0.00") : row(what, code, "", `${sign}5.00`));
      const { activities } = normalize(await parse([["D", "Cash"], ["E", "Cash"], ["M", "RRSP"], ["N", "TFSA"]].map(([id, label]) => account(`9ZZ1${id}`, `${label}-${id}`, "CAD", [
        ...[...sent].filter((x) => x === id).map(() => move("TFROUT", "-")), ...[...arrived].filter((x) => x === id).map(() => move("TFR-IN", "")), ...(id === "N" ? printed : [])]))));
      return activities.filter((a) => a.transferGroup).map((a) => a.accountId.at(-1)).join("");
    };
    // Both sent theirs to the same account.
    expect(await linked("DM", "NN")).toBe("DMNN");
    // One of the two sent them elsewhere, and what theirs had cost can differ. From one account they all had the same cost.
    expect([await linked("DM", "N"), await linked("DD", "N")]).toEqual(["", "DN"]);
    // One of the two came from elsewhere. For money none of this matters.
    expect([await linked("D", "NN"), await linked("D", "NN", money), await linked("DM", "N", money)]).toEqual(["", "DN", "DN"]);
    // It is no clearer when they pass through an account that day.
    expect([await linked("DM", "MN"), await linked("DEM", "MN"), await linked("DM", "MMN")]).toEqual(["DMMN", "", ""]);
    // A cost that NDEX prints for one of two arrivals can be for either.
    const printed = [row(units, "COST", "-5", "50.00"), row(units, "COST", "5", "-60.00"), row(["", "COST ADJUSTMENT"], "COST", "", "10.00")];
    expect([await linked("DM", "NN", units, printed), await linked("D", "N", units, printed)]).toEqual(["", "DN"]);
  });

  it("keeps units that move to a security's listing in the other country inside the household, but as two transfers", async () => {
    const day = "2030/01/20";
    const move = (id: string, sign: string, code: string): Row => [day, day, "TD", "TORONTO DOMINION BANK", code, `${sign}10`, "0.00"];
    const cost: Row[] = [[day, day, "TD", "TORONTO DOMINION BANK", "COST", "-10", "550.00"], [day, day, "TD", "TORONTO DOMINION BANK", "COST", "10", "-600.00"], [day, day, "", "COST ADJUSTMENT", "COST", "", "50.00"]];
    const bought: Row[] = [["2030/01/10", "2030/01/11", "TD", "TORONTO DOMINION BANK", "BUY", "10", "-800.00"], move("9ZZ1D", "-", "TFROUT")];
    const moved = async (...into: Row[]) => {
      const { activities, diagnostics } = normalize(await parse([account("9ZZ1D", "Cash-D", "CAD", bought), account("9ZZ1F", "Cash USD-F", "USD", into)]));
      return { legs: activities.filter((a) => a.type.startsWith("TRANSFER")), codes: diagnostics.map((d) => d.code) };
    };
    const { legs, codes } = await moved(move("9ZZ1F", "", "TFR-IN"));
    expect(legs).toMatchObject([{ flow: "internal", security: { venue: "CA" }, flags: [] }, { flow: "internal", security: { venue: "US" }, flags: ["MISSING_COST"] }]);
    expect([legs.map((l) => l.transferGroup), codes]).toEqual([[undefined, undefined], []]);
    expect((await moved(move("9ZZ1F", "", "TFR-IN"), ...cost)).legs[1]).toMatchObject({ unitPrice: "60", flags: [] });
  });

  it("asks the position report where a ticker is listed that no booking explains", async () => {
    const xlb = (code: string, quantity: string, amount = "0.00"): Row => ["2030/01/20", "2030/01/20", "XLB", "MATERIALS SEL SEC SPDR", code, quantity, amount];
    const cad = (...more: Row[]) => account("9ZZ1D", "Cash-D", "CAD", [xlb("TFR-IN", "10"), ...more]);
    const both = [cad(), account("9ZZ1F", "Cash USD-F", "USD", [xlb("TFR-IN", "10")])];
    const listing = async (specs: AccountSpec[], ...listed: ("CA" | "US")[]) => {
      const r = normalize(await parse(specs), listed.length ? { listed: listed.map((venue) => ({ symbol: "XLB", venue })) } : {});
      return [r.activities.find((a) => a.accountId === "9ZZ1D")!.security!.venue, r.diagnostics.find((d) => d.code === "SECURITY_ASSUMED")?.message];
    };
    expect(await listing([cad()], "US")).toEqual(["US", undefined]);
    expect(await listing(both, "US")).toEqual(["US", undefined]);
    // One ticker can be two securities, so a US-dollar account says nothing about this one.
    expect(await listing(both, "US", "CA")).toEqual(["CA", undefined]);
    expect(await listing(both)).toEqual(["CA", expect.stringMatching(/assumed to be Canadian\. The position report for the same day can tell/)]);
    // Nothing is left here, so what the report lists is held elsewhere.
    expect(await listing([cad(xlb("TFROUT", "-10"))], "US")).toEqual(["CA", expect.stringMatching(/assumed to be Canadian$/)]);
    expect(await listing([cad(xlb("BUY", "1", "-90.00"))], "US")).toEqual(["CA", undefined]);
  });

  it("keeps whole units whole after any split, and refuses one that leaves none", async () => {
    const split = (before: string, added: string) => one(["2030/01/10", "2030/01/11", "ZCS", "BMO SHORT CORP BD", "BUY", before, "-900.00"], ["2030/01/25", "2030/01/25", "ZCS", "BMO SHORT CORP BD", "SPLIT", added, "0.00"]);
    // 1 for 3, 3 for 2 with a fraction paid out, 4 for 3, and a reinvested fraction.
    for (const [before, added, after] of [["300", "-200", "100"], ["31", "15", "46"], ["300", "100", "400"], ["10.5", "3.5", "14"]] as const) {
      const [r, normalized] = [await split(before, added)].map((x) => [x, normalize(x)] as const)[0]!;
      expect([replay(normalized.activities).units.get("9ZZ1D")!.get("ZCS@CA")!.toFixed(), reconcile({ activity: r, normalized }).ok]).toEqual([after, true]);
    }
    // The old units out and the new ones in.
    const consolidation = await one(["2030/01/10", "2030/01/11", "ZCS", "BMO SHORT CORP BD", "BUY", "100", "-900.00"],
      ["2030/01/25", "2030/01/25", "ZCS", "BMO SHORT CORP BD", "SPLIT", "-100", "0.00"], ["2030/01/25", "2030/01/25", "ZCS", "BMO SHORT CORP BD", "SPLIT", "10", "0.00"]);
    expect(normalize(consolidation).activities.filter((a) => a.type === "SPLIT")).toMatchObject([{ amount: "0.1", quantity: "-90", sources: [{ quantity: "-100" }, { quantity: "10" }] }]);
    for (const [added, reason] of [["-10", /^This split leaves no units/], ["-20", /^Not all units held before this split are known\. Export a report that starts earlier/]] as const)
      expect(normalize(await split("10", added)).diagnostics).toMatchObject([{ severity: "error", code: "SPLIT_WITHOUT_POSITION", message: expect.stringMatching(reason) }]);
  });

  it("gives a row the same id whatever name NDEX prints for the security", async () => {
    const row = (name: string): Row => ["2030/01/02", "2030/01/02", "XLB", `${name} CONV TO CAD`, "BUY", "1", "-90.00"];
    const [a, b] = [normalize(await one(row("ENERGY SELECT"))), normalize(await one(row("STATE ST EGY")))];
    expect(a.activities[0]!.id).toBe(b.activities[0]!.id);
  });
});

describe("reconcile", () => {
  it("passes for a consistent set of reports", async () => {
    const h = (await parseDocument("h.pdf", await positionPdf("February 28, 2030", "1.4000", positions()))).sections[0] as PositionReport;
    const r = reconcile({ activity: report, normalized: result, positions: h });
    expect(r.groups.flatMap((g) => g.checks.filter((c) => !c.ok))).toEqual([]);
    expect(r).toMatchObject({ ok: true, skipped: [] });
  });

  it.each([
    ["a dropped activity", (r: typeof result) => r.activities.splice(3, 1)],
    ["a wrong type", (r: typeof result) => { r.activities.find((a) => a.type === "SELL")!.type = "BUY"; }],
    ["a merged ticker", (r: typeof result) => { r.activities.filter((a) => a.security?.symbol === "CLF").forEach((a) => { a.security = { symbol: "CLF", venue: "US" }; }); }],
  ])("fails after %s", async (_name, damage) => {
    const h = (await parseDocument("h.pdf", await positionPdf("February 28, 2030", "1.4000", positions()))).sections[0] as PositionReport;
    const broken = structuredClone(result);
    damage(broken);
    expect(reconcile({ activity: report, normalized: broken, positions: h }).ok).toBe(false);
  });

  it("does not compare units across different dates", async () => {
    const h = (await parseDocument("h.pdf", await positionPdf("January 31, 2030", "1.4000", positions()))).sections[0] as PositionReport;
    expect(reconcile({ activity: report, normalized: result, positions: h }).skipped).toHaveLength(1);
  });
});
