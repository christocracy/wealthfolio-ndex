/**
 * Runs against real NDEX reports on this computer. The reports and the figures
 * they must match live in private/, which Git ignores. Skipped when absent.
 */
import Decimal from "decimal.js";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parseDocument } from "../../src/ingestion/parse-document";
import { readPdfText } from "../../src/ingestion/pdf-text";
import type { ActivityReport, ParsedDocument, PerformanceReport, PositionReport, RealizedGainsReport, RorSummary, UnrealizedGainsReport } from "../../src/ingestion/types";
import { securityName } from "../../src/normalization/securities";
import { readStatus } from "../../src/persistence/monthly-service";
import { commitImport, planImport, undoImport, type ImportPlan } from "../../src/persistence/import-service";
import { checkValuation } from "../../src/persistence/valuation-service";
import { compareReturns } from "../../src/reconciliation/performance";
import { mortgageSchedule } from "../../src/retirement/mortgage";
import { planProblems, readPlan } from "../../src/retirement/plan";
import { monthName, monthNumber } from "../../src/retirement/months";
import { activityPdf, onePdf } from "../support/ndex-pdf";
import { activity as invented } from "../support/scenario";
import { withoutPixels } from "../support/png";
import { lastDay } from "../../src/workflow/schedule";
import { FakeHost } from "../support/fake-host";

const plusDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
const dayBefore = (d: string) => plusDays(d, -1);
const nextMonth = (m: string) => monthName(monthNumber(m) + 1);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const file = join(root, "private/expected.json");
const planFile = join(root, "private/retirement-assumptions.json");
const assumptions = existsSync(planFile) ? JSON.parse(readFileSync(planFile, "utf8")) : null;
const expected = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
const dir = expected && resolve(root, expected.reportsDir);
const available = Boolean(dir && existsSync(dir));
/** Tickers the program itself has to know, because they trade on another exchange, and one that is also a word. */
const NAMED_IN_CODE = new Set(["FLUR", "HISA", "VGAB", "CASH"]);
if (!available && process.env.NDEX_REQUIRE_PRIVATE) throw new Error("private/expected.json or its reports folder is missing");

describe.skipIf(!available)("real NDEX reports", () => {
  let documents: ParsedDocument[];
  let activity: ActivityReport;
  let plan: ImportPlan;
  const host = new FakeHost();
  const section = <T>(kind: string) => documents.flatMap((d) => d.sections).find((s) => s.kind === kind) as T;
  const files = () => readdirSync(dir).filter((f) => f.endsWith(".pdf")).sort().map((f) => new Uint8Array(readFileSync(join(dir, f))));

  beforeAll(async () => {
    documents = await Promise.all(files().map((bytes, i) => parseDocument(`${i}.pdf`, bytes)));
    activity = section("activity");
    plan = await planImport(host, documents);
  });

  it("reads every page and row", () => {
    expect(activity.pageCount).toBe(expected.pages);
    expect(activity.declaredPageCount).toBe(expected.pages);
    expect(activity.accounts).toHaveLength(expected.accounts);
    expect(activity.accounts.reduce((n, a) => n + a.rows.length, 0)).toBe(expected.activityRows);
    expect(activity.header).toMatchObject({ periodStart: expected.periodStart, periodEnd: expected.periodEnd });
    expect(documents.flatMap((d) => d.diagnostics).filter((d) => d.severity === "error")).toEqual([]);
  });

  it("leaves nothing from the reports in any file Git would take", async () => {
    const { householdId, householdName } = activity.header;
    const position = section<PositionReport>("position");
    const { sales } = section<RealizedGainsReport>("realized-gains");
    const { holdings } = section<UnrealizedGainsReport>("unrealized-gains");
    const rows = activity.accounts.flatMap((a) => a.rows);
    const pages = (await Promise.all(files().map(async (bytes) => (await readPdfText(bytes)).pages))).flat();
    const numbers = [householdId, ...activity.accounts.map((a) => a.accountId)].filter((x): x is string => Boolean(x));
    // Six digits or more, such as 1234.56. Shorter ones turn up by chance.
    const telling = (v: string | null) => v && v.replace(/\D/g, "").replace(/^0+|0+$/g, "").length >= 6 ? [v.replace("-", "")] : [];
    const word = (v: string, flags = "iu") => new RegExp(`(?<![\\p{L}\\p{N}])${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, flags);
    const secrets: Record<string, RegExp[]> = {
      number: numbers.flatMap((x) => [x, x.replace(/-/g, ""), x.replace(/^(..)(....)/, "$1-$2-"), x.replace(/^(.)(.+)(.)$/, "$1-$2-$3")]).map((x) => word(x)),
      name: [householdName, ...(householdName ?? "").split(/\s+/).filter((x) => x.length > 2), ...activity.accounts.map((a) => a.label)].filter((x): x is string => Boolean(x)).map((x) => word(x)),
      security: [
        ...[...new Set([...rows, ...position.positions].map((r) => r.symbol))].filter((x): x is string => Boolean(x) && !NAMED_IN_CODE.has(x!)).map((x) => word(x, "u")),
        ...[...new Set([...rows.filter((r) => r.symbol).map((r) => securityName(r.description)), ...[...position.positions, ...sales, ...holdings].map((p) => p.description)])].filter((x) => x.length > 5).map((x) => word(x)),
      ],
      amount: [...new Set([
        ...pages.flatMap((p) => p.items.flatMap((i) => i.text.replace(/,/g, "").match(/\d+(\.\d+)?/g) ?? [])),
        ...rows.map((r) => r.quantity), ...plan.normalized!.activities.map((a) => a.unitPrice ?? null),
      ].flatMap(telling))].map((x) => word(x)),
    };
    if (assumptions) {
      // The house is valued on the current month, which says nothing. Round milestones only tell something together.
      const { houseAsOf: _, targets, ...facts } = assumptions as Record<string, string> & { targets: string[] };
      secrets.plan = [...Object.values(facts).filter((v) => v.replace(/\D/g, "").length >= 3).map((x) => word(x)), new RegExp(targets.join("\\W+"))];
    }
    for (const [kind, list] of Object.entries(secrets)) expect(list.length, kind).toBeGreaterThan(0);
    const published = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter((f) => f && existsSync(join(root, f)));
    expect(published).toContain("tests/reports/real-reports.test.ts");
    // Kinds and file names only, so that a failure prints nothing private.
    const leaks = published.flatMap((f) => {
      // Invented reports write a name that wraps with "\n" in it.
      const text = withoutPixels(f, readFileSync(join(root, f))).toString("utf8").replace(/(\d),(?=\d{3})/g, "$1").replaceAll("\\n", " ");
      return Object.entries(secrets).filter(([, list]) => list.some((x) => x.test(text))).map(([kind]) => `${kind}: ${f}`);
    });
    expect(leaks).toEqual([]);
  });

  it.skipIf(!assumptions)("reads the private retirement assumptions", () => {
    const own = readPlan(readFileSync(planFile, "utf8"));
    expect(planProblems(own, own.houseAsOf)).toEqual([]);
    const s = mortgageSchedule(own);
    expect(s.at(-1)!.balance.toFixed(2)).toBe("0.00");
    // A mortgage taken over 25 or 30 years, partly paid.
    expect(s.length).toBeGreaterThan(200);
    expect(s.length).toBeLessThan(360);
  });

  it("uses every source row exactly once", () => {
    const n = plan.normalized!;
    const ids = [...n.activities.flatMap((a) => a.sources), ...n.memos.flatMap((m) => m.sources), ...n.unknown].map((s) => s.id);
    expect(ids).toHaveLength(expected.activityRows);
    expect(new Set(ids).size).toBe(expected.activityRows);
    expect(n.unknown).toEqual([]);
  });

  it("reconciles cash for every account, and units and cash for the household, exactly", () => {
    const group = (id: string) => plan.reconciliation!.groups.find((g) => g.id === id)!.checks;
    for (const id of ["raw-cash", "normalized-cash"]) {
      expect(group(id)).toHaveLength(expected.accounts);
      expect(group(id).filter((c) => !c.exact)).toEqual([]);
    }
    expect(group("household-units")).toHaveLength(expected.heldSecurities);
    expect(group("household-units").filter((c) => !c.exact)).toEqual([]);
    expect(group("account-units").filter((c) => !c.exact || !c.ok)).toEqual([]);
    expect(group("household-cash").filter((c) => !c.exact)).toEqual([]);
    expect(plan.reconciliation).toMatchObject({ ok: true, skipped: [] });
  });

  it("finds every cost that the activity report leaves out, and agrees with every other cost that NDEX prints", () => {
    const flagged = (flag: "DERIVED_COST" | "MISSING_COST") => plan.normalized!.activities.filter((a) => a.flags.includes(flag)).length;
    expect([flagged("DERIVED_COST"), flagged("MISSING_COST")]).toEqual([expected.derivedCosts, 0]);
    const [costs, units] = ["book-cost", "holdings"].map((id) => plan.reconciliation!.groups.find((g) => g.id === id)!.checks);
    const { sales } = section<RealizedGainsReport>("realized-gains");
    const { holdings } = section<UnrealizedGainsReport>("unrealized-gains");
    expect([units!.length, units!.filter((c) => !c.exact).length]).toEqual([holdings.length, 0]);
    expect(costs).toHaveLength(sales.length + holdings.length);
    // Labels hold names, so only the size of a difference is shown. See private/after-import.md for the one that is left.
    expect(costs!.filter((c) => !c.ok)).toHaveLength(expected.differentCosts);
    expect(costs!.filter((c) => c.ok && Math.abs(Number(c.difference)) > 0.02).length).toBe(0);
  });

  it("reads all of them from one PDF as well as from several", async () => {
    // With an invented report in front, which must not mix with the real ones.
    const merged = await parseDocument("all.pdf", await onePdf(await activityPdf(invented()), ...files()));
    const essence = (sections: unknown) => JSON.stringify(sections, (key, v) => (key === "page" || key === "createdOn" ? undefined : v));
    const apart = documents.flatMap((d) => d.sections);
    expect(merged.sections.map((s) => s.kind)).toEqual(["activity", ...apart.map((s) => s.kind)]);
    expect(essence(merged.sections.slice(1)) === essence(apart)).toBe(true);
    expect(merged.unused.map((u) => u.lastPage - u.firstPage)).toEqual(documents.flatMap((d) => d.unused).map((u) => u.lastPage - u.firstPage));
    expect(merged.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("reads positions without counting subtotals", () => {
    const report = section<PositionReport>("position");
    expect(report.positions).toHaveLength(expected.heldSecurities);
    expect(report.total.marketValue).toBe(expected.marketValue);
    const rounding = plan.reconciliation!.groups.find((g) => g.id === "position-arithmetic")!.checks.filter((c) => !c.exact);
    expect(rounding.every((c) => Math.abs(Number(c.difference)) <= 0.02)).toBe(true);
  });

  it("keeps both of NDEX's returns, and fees account for the gap", () => {
    const monthly = section<PerformanceReport>("performance");
    expect(monthly.months).toHaveLength(expected.months);
    expect([monthly.months[0]!.period, monthly.months.at(-1)!.period]).toEqual([expected.firstMonth, expected.lastMonth]);
    for (const m of monthly.months)
      expect(Math.abs(Number(m.endingValue) - Number(m.beginningValue) - Number(m.netFlows) - Number(m.change)), m.period).toBeLessThanOrEqual(2);
    const all = compareReturns(monthly, section<RorSummary>("ror-summary"), activity);
    expect(all.find((c) => c.label === "YTD")).toMatchObject({ summaryPct: expected.ytdSummaryPct, linkedMonthlyPct: expected.ytdLinkedPct });
    for (const c of all) expect(Math.abs(Number(c.linkedBeforeFeesPct) - Number(c.summaryPct)), c.label).toBeLessThanOrEqual(0.05);
  });

  it("imports, ignores a repeat, and undoes cleanly", async () => {
    const first = await commitImport(host, plan);
    expect(first).toMatchObject({ verified: true, batch: { status: "complete", imported: plan.toCreate.length } });
    const again = await planImport(host, documents);
    expect(again).toMatchObject({ toCreate: [], toReplace: [], alreadyPresent: plan.toCreate.length, blockers: [] });
    // Units and cash read back, at NDEX's own prices and rate, make its total to the cent.
    const { position, months } = await checkValuation(host);
    expect(position).toMatchObject({ reported: expected.marketValue, atReportPrices: expected.marketValue });
    // This stand-in has no market prices, so no month may claim a total.
    expect(months).toHaveLength(expected.months);
    expect(months.every((m) => m.status === "incomplete" && m.rebuilt === null)).toBe(true);
    await undoImport(host, first.batch.id);
    expect(host.rows).toEqual([]);
  });

  /**
   * NDEX's reports go by the day it entered a row, which it does not print. It lists rows in that order, so none was entered
   * before the latest trade date above it. Each report starts on the first day, because NDEX enters corrections of older trades
   * with their old dates.
   */
  it.each(["entered", "tradeDate", "settlementDate"] as const)("gives the same result month by month as all at once, when reports go by the day %s", async (by) => {
    const monthly = section<PerformanceReport>("performance").months.map((m) => m.period);
    const { periodStart, periodEnd } = activity.header;
    const entered = new Map(activity.accounts.flatMap((a) => {
      let day = "";
      return a.rows.map((r) => [r, (day = r.tradeDate > day ? r.tradeDate : day)] as const);
    }));
    const dated = (r: ActivityReport["accounts"][number]["rows"][number]) => (by === "entered" ? entered.get(r)! : r[by]);
    /** The report NDEX would have printed for part of the period. */
    const part = (to: string, from = periodStart!, numberOf = (id: string) => id): ParsedDocument => {
      const accounts = activity.accounts.map((a) => {
        const sum = (keep: (d: string) => boolean) => a.rows.filter((r) => keep(dated(r))).reduce((s, r) => s.plus(r.amount ?? 0), new Decimal(a.openingCash));
        const rows = a.rows.filter((r) => dated(r) >= from && dated(r) <= to).map((r) => ({ ...r, accountId: numberOf(r.accountId) }));
        return { ...a, accountId: numberOf(a.accountId), rows, openingDate: dayBefore(from), closingDate: to, openingCash: sum((d) => d < from).toFixed(2), closingCash: sum((d) => d <= to).toFixed(2) };
      });
      const report = { ...activity, accounts, header: { ...activity.header, periodStart: from, periodEnd: to, createdOn: to } };
      return { fileName: `${to}.pdf`, sha256: `part-${from}-${to}`, sections: [report], unused: [], diagnostics: [], pageCount: 1 };
    };
    const live = new FakeHost();
    const [first, ...others] = monthly.slice(-4);
    await commitImport(live, await planImport(live, [part(lastDay(first!))]), undefined, new Date(Date.UTC(2030, 0, 1)));
    let covered = lastDay(first!);
    // The last month of the report is not over yet.
    for (const [i, end] of [...others.map(lastDay), periodEnd!].entries()) {
      const month = end.slice(0, 7);
      const due = await readStatus(live, `${nextMonth(month)}-02`);
      expect(due).toMatchObject({ month, due: true });
      expect(due.reports.find((r) => r.report === "activity")).toMatchObject({ from: periodStart, have: false });
      // Only the last month, or with shortened account numbers, it is refused and says what to change.
      expect((await planImport(live, [part(end, plusDays(covered, 1))])).blockers, month).toEqual([expect.stringContaining(`Export it again from ${periodStart}`)]);
      for (const mark of ["", "XXXX", "****"])
        expect((await planImport(live, [part(end, undefined, (id) => mark + id.slice(-3))])).blockers, month).toEqual([expect.stringContaining('Untick "Display confidential client/account Ids"')]);
      const p = await planImport(live, [part(end)]);
      expect(p.blockers, month).toEqual([]);
      expect((await commitImport(live, p, undefined, new Date(Date.UTC(2030, 0, 2 + i)))).verified, month).toBe(true);
      covered = end;
    }
    const essence = (h: FakeHost) => h.rows.map((r) => [r.activityType, r.date, r.assetSymbol, r.quantity, r.amount, r.accountId && h.accountRows.find((a) => a.id === r.accountId)!.accountNumber, Boolean(r.group)].join("|")).sort();
    const whole = new FakeHost();
    await commitImport(whole, await planImport(whole, [part(periodEnd!)]));
    const [a, b] = [essence(live), essence(whole)];
    // Counts only, so that a failure prints no private row.
    expect([a.length, a.filter((x, i) => x !== b[i]).length]).toEqual([b.length, 0]);
  }, 60_000);
});
