import type { EventsAPI, FilesAPI, MarketDataAPI } from "@wealthfolio/addon-sdk/host-api";
import Decimal from "decimal.js";
import { securityKey, securityLabel } from "../normalization/types";
import { householdUnits, replay } from "../reconciliation/ledger";
import { notListed } from "../valuation/position-check";
import { lastDay, lastWeekday, monthlyStatus, localToday, type MonthlyStatus } from "../workflow/schedule";
import { lastDayIn, listBatches, unfinishedBatches } from "./batches";
import { readAccounts, type Progress } from "./import-service";
import { calculatePerformance, gapWarning, type PerformanceHost, type PerformanceResult } from "./performance-service";
import { calculateRetirement, householdProblems, readHousehold, type Household, type RetirementHost, type RetirementResult } from "./retirement-service";
import { checkValuation, readHoldings, savedReports, type ValuationResult } from "./valuation-service";

export interface MonthlyHost extends PerformanceHost, Omit<RetirementHost, "portfolio" | "accounts" | "activities" | "storage"> {
  portfolio: PerformanceHost["portfolio"] & RetirementHost["portfolio"];
  market: Pick<MarketDataAPI, "sync">;
  events: { market: Pick<EventsAPI["market"], "onSyncStart">; portfolio: Pick<EventsAPI["portfolio"], "onUpdateComplete" | "onUpdateError"> };
  files: Pick<FilesAPI, "openSaveDialog">;
}

/**
 * - done: finished with nothing new to look at. Details are for information
 * - attention: finished, but something needs a look
 * - skipped: not possible yet, and nothing else depends on it
 * - failed: no figure was produced
 */
export type StepStatus = "done" | "attention" | "skipped" | "failed";
export interface UpdateStep { id: "prices" | "months" | "performance" | "retirement"; name: string; status: StepStatus; details: string[] }

/** What one monthly update found. Kept as a dated trail; amounts are CAD. */
export interface UpdateRecord {
  at: string;
  /** The newest import it was based on. Undoing that import retires this record. */
  batchId: string;
  /** Last day covered. Only the newest record of each day is shown. */
  through: string;
  value: string;
  /** Net money put in since the first day. */
  invested: string;
  twrAnnual: string | null;
  xirr: string | null;
  benchmarks: { name: string; ahead: string | null }[];
  netWorth: string | null;
  /** After-tax yearly spending the plan could support. */
  affordable: string | null;
  attention: number;
  /** Month-ends that it showed as too far from NDEX. */
  gaps: string[];
}

export interface UpdateChange {
  since: string;
  /** Recalculated now, from the same days. */
  before: string;
  added: string;
  gain: string;
  now: string;
  /** What the earlier update recorded, when it differs by more than 0.1%. */
  recorded: string | null;
}

export interface UpdateResult {
  at: string;
  steps: UpdateStep[];
  record: UpdateRecord | null;
  change: UpdateChange | null;
  valuation: ValuationResult | null;
  performance: PerformanceResult | null;
  household: Household | null;
  retirement: RetirementResult | null;
}

const UPDATES = "updates";
/** In percent. About twice the usual gap between NDEX's printed prices and market closes. */
const MAX_KNOWN_GAP = "0.5";
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function readStatus(host: MonthlyHost, today = localToday()): Promise<MonthlyStatus> {
  const { months, position, coveredFrom, enteredTo } = await savedReports(host);
  return monthlyStatus({ coveredFrom, coveredTo: enteredTo, months: months.map((m) => m.period), positionDate: position && lastDayIn(position) }, today);
}

/** Every update kept, oldest first, without those whose import was undone. */
async function savedUpdates(host: Pick<MonthlyHost, "storage">): Promise<UpdateRecord[]> {
  const raw = await host.storage.get(UPDATES);
  const active = new Set((await listBatches(host)).filter((b) => b.status === "complete").map((b) => b.id));
  return ((raw ? JSON.parse(raw) : []) as UpdateRecord[]).filter((u) => active.has(u.batchId));
}

/** Past updates, oldest first, the newest for each day covered. Undoing its import brings back the one before it. */
export const listUpdates = async (host: Pick<MonthlyHost, "storage">): Promise<UpdateRecord[]> =>
  [...new Map((await savedUpdates(host)).map((u) => [u.through, u])).values()];

export interface Timing { finish: number; retry: number }
/** Prices for a month usually arrive within seconds; a first download can take minutes. */
const TIMING: Timing = { finish: 180_000, retry: 5_000 };
/** Tries in a row without news before giving up: longer than the 30 seconds one download may take. */
const PATIENCE = 7;
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * Securities whose newest price is from before the last weekday covered, and
 * those sold since that have no price at all: past days cannot be valued without
 * one. Only what came and went within a day needs none, unless it came from
 * outside. Wealthfolio reports success even when a provider sent nothing.
 */
async function outdatedPrices(host: MonthlyHost): Promise<string[]> {
  const { reports, activities, prices } = await readHoldings(host, () => {});
  const due = lastWeekday(reports.coveredTo);
  const held = householdUnits(replay(activities));
  const of = (key: string) => activities.filter((a) => a.security && securityKey(a.security) === key);
  const needsPrice = (own: typeof activities) =>
    own.some((a) => a.flow === "external" || householdUnits(replay(own.filter((b) => b.date <= a.date))).size);
  return [...new Set(activities.flatMap((a) => (a.security ? [securityKey(a.security)] : [])))].flatMap((key) => {
    const newest = prices.get(key)?.at(-1)?.date;
    if (newest ? !held.has(key) || newest >= due : !needsPrice(of(key))) return [];
    return [`${securityLabel(key)}: ${newest ? `the newest price is from ${newest}` : "no market price"}`];
  }).sort();
}

/** Asks Wealthfolio for new prices, waits for it to finish, then checks that they came. */
async function refreshPrices(host: MonthlyHost, timing: Timing, progress: Progress): Promise<string[]> {
  const { stored } = await readAccounts(host, await host.accounts.getAll());
  // An empty list would refresh nothing, not everything.
  const assets = [...new Set(stored.flatMap((s) => (s.details.assetId ? [s.details.assetId] : [])))];
  if (!assets.length) return [];
  // Wealthfolio does one job at a time: it downloads prices, then recalculates. The end of a job that began
  // before this one was asked for does not count, because it may not know the new prices or activities.
  let [working, finished, failed] = [false, 0, false];
  let settle = () => {};
  const first = new Promise<void>((done) => { settle = done; });
  const end = (problem: boolean) => () => {
    if (!working) return;
    [working, finished, failed] = [false, finished + 1, problem];
    settle();
  };
  const stop = await Promise.all([
    host.events.market.onSyncStart(() => { working = true; }),
    host.events.portfolio.onUpdateComplete(end(false)), host.events.portfolio.onUpdateError(end(true)),
  ]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = performance.now() + timing.finish;
    await host.market.sync(assets, false);
    await Promise.race([first, new Promise<void>((done) => { timer = setTimeout(done, timing.finish); })]);
    // Wealthfolio has jobs of its own, and no signal says which job ended. So late prices get more time while anything still happens.
    let outdated = await outdatedPrices(host);
    for (let idle = 0; (outdated.length || working) && idle < PATIENCE;) {
      progress("Waiting for prices");
      const [missing, signals] = [outdated.length, finished];
      await pause(timing.retry);
      outdated = await outdatedPrices(host);
      const news = working || outdated.length < missing || finished > signals;
      idle = news && performance.now() < deadline ? 0 : idle + 1;
    }
    return [
      ...(failed ? ["Wealthfolio reported a problem while recalculating. The figures below use the prices it has"] : []),
      ...(working || !finished ? ["Wealthfolio has not finished yet. The figures below use the prices and account values it has. Update again later"] : []),
      ...outdated,
    ];
  } finally {
    clearTimeout(timer);
    await Promise.all(stop.map((s) => s()));
  }
}

/** The prices of the last days are missing, or the month ended with a holiday. */
const endsEarly = (m: { period: string; date: string }) => m.date < lastWeekday(lastDay(m.period));

/**
 * Everything that follows an import: prices, month-ends, returns, benchmarks
 * and the retirement plan. Changes nothing in Wealthfolio except its prices.
 * One step failing does not stop the others, and is always reported.
 */
export async function runUpdate(host: MonthlyHost, progress: Progress = () => {}, now = new Date(), timing = TIMING): Promise<UpdateResult> {
  const batches = (await listBatches(host)).filter((b) => b.status === "complete");
  const batch = batches[batches.length - 1];
  if (!batch) throw new Error("Import your NDEX reports first");
  // The result is kept for later comparisons, so it must never come from half an import.
  if ((await unfinishedBatches(host)).size) throw new Error("An earlier import is still unfinished. Past imports shows what to do. Then update again");
  const result: UpdateResult = { at: now.toISOString(), steps: [], record: null, change: null, valuation: null, performance: null, household: null, retirement: null };
  const step = async (id: UpdateStep["id"], name: string, work: () => Promise<{ skipped?: boolean; details: string[]; notes?: string[] }>) => {
    try {
      const { skipped, details, notes = [] } = await work();
      result.steps.push({ id, name, status: skipped ? "skipped" : details.length ? "attention" : "done", details: [...details, ...notes] });
    } catch (e) {
      result.steps.push({ id, name, status: "failed", details: [messageOf(e)] });
    }
  };

  await step("prices", "Refresh market prices", async () => {
    progress("Refreshing market prices");
    return { details: await refreshPrices(host, timing, progress) };
  });

  await step("months", "Compare month-ends with NDEX", async () => {
    const { months, position, coveredTo } = await savedReports(host);
    if (!months.length && !position) return { skipped: true, details: ["Import the monthly return report to compare"] };
    const checked = await checkValuation(host, progress);
    result.valuation = checked;
    const notes = position && !checked.position
      ? [`The position report of ${position.header.periodEnd} is from after the last day your activity reports cover, so it was not compared`] : [];
    if (!checked.months.length && !checked.position) return { skipped: true, details: notes };
    // Small gaps that the last update showed for the same day are only listed, so that a new one stands out.
    const shown = new Set((await listUpdates(host)).at(-1)?.gaps);
    const outside = checked.months.filter((m) => m.status === "outside");
    const known = outside.filter((m) => shown.has(m.date) && new Decimal(m.differencePct ?? 100).abs().lt(MAX_KNOWN_GAP));
    if (known.length) notes.push(`Seen before: ${known.map((m) => `${m.period} (${m.differencePct}%)`).join(", ")}`);
    return { notes, details: [
      ...checked.months.filter((m) => m.status === "incomplete").map((m) => `${m.period}: missing ${m.missing.join("; ")}`),
      ...outside.filter((m) => !known.includes(m)).map((m) => `${m.period}: ${m.differencePct}% from NDEX`
        + (endsEarly(m) ? `. The month's last price is from ${m.date}, so that day was compared` : ", more than that day's prices explain")),
      ...(checked.position && !checked.position.matches ? [`Units or cash do not match the position report of ${checked.position.date}${notListed(checked.position)}. ${checked.position.date === coveredTo
        ? "Drop it in again together with the activity report to see where they differ"
        : `NDEX may have entered something since, under an earlier date. Import a position report as of ${coveredTo} to check again`}`] : []),
    ] };
  });

  await step("performance", "Recalculate returns and benchmarks", async () => {
    const p = await calculatePerformance(host, progress);
    result.performance = p;
    const last = (await listUpdates(host)).at(-1)?.through ?? "";
    return { notes: gapWarning(p.gaps.filter((g) => g.until <= last)).map((w) => `Seen before: ${w}`), details: [
      ...p.warnings, ...gapWarning(p.gaps.filter((g) => g.until > last)),
      ...p.priceProblems.map((c) => `${securityLabel(c.security)}: ${c.status === "disagrees" ? "its prices disagree with your trades. A split may be missing" : "no market price to check your trades against"}`),
      ...p.benchmarks.flatMap((b) => (b.problem ? [`${b.name}: ${b.problem}`] : [])),
    ] };
  });

  await step("retirement", "Update the retirement plan", async () => {
    progress("Projecting retirement");
    const household = await readHousehold(host, localToday(now));
    result.household = household;
    const problems = householdProblems(household);
    const unvalued = household.accounts.filter((a) => a.value === null).map((a) => `${a.name}: Wealthfolio has no complete value for it yet`);
    if (problems.length) return { skipped: true, details: [
      ...household.warnings, ...unvalued, ...(problems.length > unvalued.length ? ["The retirement page still needs some facts from you"] : []),
    ] };
    result.retirement = calculateRetirement(household);
    return { details: household.warnings };
  });

  if (result.performance) {
    const p = result.performance;
    const base = result.retirement?.scenarios[0];
    const updates = await listUpdates(host);
    const isSame = (u: UpdateRecord) => u.through === p.to && u.batchId === batch.id;
    const same = updates.find(isSame);
    const record: UpdateRecord = {
      at: result.at, batchId: batch.id, through: p.to, value: p.own.finalValue, invested: p.invested[p.invested.length - 1]!,
      twrAnnual: p.own.twrAnnual, xirr: p.own.xirr, benchmarks: p.benchmarks.map((b) => ({ name: b.name, ahead: b.ahead })),
      // Updating again must not lose what the last update of the same import could still work out.
      netWorth: result.retirement?.netWorth ?? same?.netWorth ?? null, affordable: base?.affordable ?? same?.affordable ?? null,
      attention: result.steps.filter((s) => s.status === "attention" || s.status === "failed").length,
      gaps: result.valuation?.months.filter((m) => m.status === "outside").map((m) => m.date) ?? updates.at(-1)?.gaps ?? [],
    };
    const earlier = updates.filter((u) => u.through < record.through);
    result.change = changeSince(p, earlier[earlier.length - 1]);
    result.record = record;
    const kept = (await savedUpdates(host)).filter((u) => !isSame(u));
    await host.storage.set(UPDATES, JSON.stringify([...kept, record].sort((a, b) => a.through.localeCompare(b.through))));
  }
  return result;
}

/** Splits the change in value into money added and gain. Without an earlier update, compares with the previous month-end. */
export function changeSince(p: PerformanceResult, earlier?: UpdateRecord): UpdateChange | null {
  const last = p.dates.length - 1;
  const i = earlier ? p.dates.lastIndexOf(earlier.through) : p.dates.findLastIndex((d) => d.slice(0, 7) < p.to.slice(0, 7));
  // A weekend has a value of its own only while the reports end with it. After that, the figures that the update recorded count.
  const start = i < 0 ? earlier : { through: p.dates[i]!, value: p.values[i]!, invested: p.invested[i]! };
  if (!start) return null;
  const [before, now] = [new Decimal(start.value), new Decimal(p.values[last]!)];
  const added = new Decimal(p.invested[last]!).minus(start.invested);
  const moved = earlier && before.minus(earlier.value).abs().gt(before.abs().times("0.001"));
  return {
    since: start.through, before: before.toFixed(2), added: added.toFixed(2), gain: now.minus(before).minus(added).toFixed(2), now: now.toFixed(2),
    recorded: moved ? earlier.value : null,
  };
}
