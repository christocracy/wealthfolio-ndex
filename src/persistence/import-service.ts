import Decimal from "decimal.js";
import type { Account, ActivityDetails, ActivityImport } from "@wealthfolio/addon-sdk";
import type { ActivityReport, Diagnostic, ParsedDocument, PositionReport } from "../ingestion/types";
import { normalize } from "../normalization/normalize";
import { venueKey, type KnownVenues } from "../normalization/securities";
import { securityKey, securityLabel, type NormalizationResult, type NormalizedActivity } from "../normalization/types";
import { asPrinted, replay, type LedgerActivity, type LedgerState } from "../reconciliation/ledger";
import { passed, positionVenue, reconcile, reconcileContinuity, type Reconciliation } from "../reconciliation/reconcile";
import { weekdayBefore } from "../workflow/schedule";
import { ensureAccounts, importedAccounts, planAccounts, usesAverageCost, type AccountPlan } from "./accounts";
import {
  coverageOf, covers, currentSnapshots, finishedWith, goneAccounts, isNewer, keptRecords, listBatches, readBatch, readReplaced, replaces, saveBatch,
  saveReplaced, saveSnapshots, unfinishedBatches, unsavedSnapshots,
  type BatchRecord, type BatchSummary, type Coverage, type PrintedCoverage, type SnapshotReport,
} from "./batches";
import type { ImportHost } from "./host";
import { balanceEdits, edits, importedToLedger, readStored, storedToLedger, toImportRow, typeInWords, type StoredActivity } from "./mapping";

/** What an activity report would change. */
interface ActivityPlan {
  /** Null without one, or when newer reports leave nothing to take from it. */
  activity: { report: ActivityReport; sha256: string } | null;
  normalized: NormalizationResult | null;
  accounts: AccountPlan[];
  toCreate: NormalizedActivity[];
  alreadyPresent: number;
  /** How many of them come from an import that never finished, so they are not linked or verified yet. */
  unfinished: number;
  /** Whether it covers later days than any import. That counts even when nothing was booked on them. */
  coversMore: boolean;
  /** Imported earlier from rows this report now shows to mean something else. */
  toReplace: StoredActivity[];
  reconciliation: Reconciliation | null;
  diagnostics: Diagnostic[];
  /** Reasons the import cannot go ahead. Empty means it can. */
  blockers: string[];
}
export interface ImportPlan extends ActivityPlan {
  documents: ParsedDocument[];
  /** NDEX's own figures that are not saved yet. */
  snapshots: SnapshotReport[];
  /** How many unfinished imports this one would finish. */
  finishes: number;
}
const nothing = (): ActivityPlan => ({
  activity: null, normalized: null, accounts: [], toCreate: [], alreadyPresent: 0, unfinished: 0, coversMore: false, toReplace: [], reconciliation: null, diagnostics: [], blockers: [],
});

/** Works out exactly what an import would do. Reads only. */
export async function planImport(host: ImportHost, documents: ParsedDocument[]): Promise<ImportPlan> {
  const diagnostics = documents.flatMap((d) => d.diagnostics);
  const blockers: string[] = [];
  const activities = documents.flatMap((d) =>
    d.sections.flatMap((s) => (s.kind === "activity" ? [{ report: s, sha256: d.sha256 }] : [])));
  if (activities.length > 1) blockers.push("Import one Client Activity Report at a time");
  const positions = documents.flatMap((d) => d.sections).find((s) => s.kind === "position") ?? null;
  const { unsaved: snapshots, older, conflicts } = await unsavedSnapshots(host,
    documents.flatMap((d) => d.sections).filter((s): s is SnapshotReport => s.kind !== "activity"));
  const households = new Set(documents.flatMap((d) => d.sections).map((s) => s.header.householdId).filter(Boolean));
  for (const c of conflicts)
    diagnostics.push({
      severity: "error", code: "CONFLICTING_REPORTS",
      message: `Two ${c.kind === "ror-summary" ? "return summaries" : `${c.kind} reports`} for ${c.header.periodEnd} show different figures`,
    });
  if (households.size > 1) blockers.push("These reports belong to different households");
  // Everything here is calculated in Canadian dollars, so figures in another currency could never be read back.
  for (const s of documents.flatMap((d) => d.sections))
    if (s.kind !== "activity" && s.header.currency !== "CAD")
      blockers.push(`The ${s.kind === "position" ? "position" : "return"} report is in ${s.header.currency ?? "an unknown currency"}. Export it from NDEX in CAD`);
  if (diagnostics.some((d) => d.severity === "error"))
    blockers.push("A report has a problem listed below. Nothing is imported until it is resolved");

  const changes = activities[0] ? await planActivities(host, activities[0], positions) : nothing();
  for (const { kind, header } of [...older, ...(changes ? [] : [activities[0]!.report])])
    diagnostics.push({
      severity: "info", code: "OLDER_REPORT",
      message: `This ${kind === "activity" ? "activity report" : kind === "position" ? "position report" : "return report"} for ${header.periodEnd} is older than one that you imported. Nothing is taken from it`,
    });
  const plan = changes ?? nothing();
  return {
    ...plan, documents, snapshots, finishes: (await finishedWith(host, covered(plan), snapshots)).length,
    diagnostics: [...diagnostics, ...plan.diagnostics], blockers: [...blockers, ...plan.blockers],
  };
}

const covered = ({ activity }: ActivityPlan): PrintedCoverage => ({
  sha256: activity?.sha256, createdOn: activity?.report.header.createdOn,
  accounts: activity?.report.accounts.map((a) => a.accountId) ?? [], from: activity?.report.header.periodStart ?? null, to: activity?.report.header.periodEnd ?? null,
});

/** Compares an activity report with what was imported before. Null when all it says differently was corrected since. */
async function planActivities(
  host: ImportHost, activity: NonNullable<ActivityPlan["activity"]>, positions: PositionReport | null,
): Promise<ActivityPlan | null> {
  const { report, sha256 } = activity;
  const plan: ActivityPlan = { ...nothing(), activity };
  const { diagnostics, blockers } = plan;
  const records = await keptRecords(host);
  const isComplete = (r: BatchRecord) => r.summary.status === "complete";
  const [complete, unfinished] = [records.filter(isComplete), records.filter((r) => !isComplete(r))];
  /** Whether one of these imports holds a report with these days or rows that NDEX printed later. Null when that is unclear. */
  const isOutdated = (by: BatchRecord[], days: Coverage, rows: { id: string }[] = []): boolean | null => {
    const newer = by.filter((r) => covers(coverageOf(r), days) || r.memos.some((m) => m.rows.some((x) => rows.some((y) => x.id === y.id))))
      .flatMap((r) => r.documents.filter((d) => d.kind === "activity" && d.sha256 !== sha256))
      .map((d) => isNewer(d.createdOn, report.header.createdOn));
    return newer.includes(true) || (newer.includes(null) ? null : false);
  };
  const wanted = covered(plan);
  if (isOutdated(complete, wanted)) return null;

  const all = await host.accounts.getAll(true);
  const open = all.filter((a) => !a.isArchived);
  const { stored: everything, foreign } = await readAccounts(host, open);
  const { idOf, gone } = importedAccounts(records, all, everything);
  plan.accounts = planAccounts(report.accounts, all, idOf);
  const lost = gone.filter((id) => wanted.accounts.includes(id));
  if (lost.length) blockers.push(goneAccounts(lost));
  for (const a of plan.accounts) if (a.problem && !lost.includes(a.ndexId)) blockers.push(`${a.name}: ${a.problem}`);
  const moved = everything.filter((s) => s.details.accountId !== idOf.get(s.metadata.ndexAccount));
  const { from } = wanted;
  const reached = from && records.map(coverageOf).filter((c) => c.from && c.from <= from).map((c) => c.to!).sort().at(-1);
  if (reached && reached < weekdayBefore(from))
    blockers.push(`This report starts on ${from}, but the last one before it ends on ${reached}. Import the days in between first`);
  if (moved.length)
    blockers.push(`Some imported activities were moved to another account in Wealthfolio, so its accounts no longer match NDEX's. Move them back first: ${list(moved.map(nameOf))}`);
  // Every other difference would only follow from these.
  if (blockers.length) return plan;

  const otherCost = plan.accounts.filter((a) => a.existing && !usesAverageCost(a.existing)).length;
  if (otherCost)
    diagnostics.push({
      severity: "warning", code: "COST_METHOD",
      message: `${otherCost} existing accounts do not use weighted average cost (WAC), the basis for Canadian gains. Change it in the account settings`,
    });
  const others = foreign.filter((d) => plan.accounts.some((a) => a.existing?.id === d.accountId)).length;
  if (others)
    diagnostics.push({
      severity: "warning", code: "OTHER_ACTIVITIES",
      message: `${others} activities in these accounts were not imported by this add-on. They are left alone and not reconciled`,
    });
  const stored = everything.filter((s) => wanted.accounts.includes(s.metadata.ndexAccount));
  const basis = basisOf([
    { ...wanted, rows: report.accounts.flatMap((a) => a.rows).map((r) => ({ traded: r.tradeDate, settled: r.settlementDate })) },
    ...records.map((r) => ({ ...coverageOf(r), rows: everything.filter((s) => s.metadata.batchId === r.summary.id).map(datesOf) })),
  ]);
  const before = openingState(report, stored.map(asSaved), basis);

  const known = venuesOf(everything);
  const normalized = normalize(report, {
    knownVenues: known,
    ...(positions?.header.periodEnd === report.header.periodEnd
      ? { listed: positions!.positions.map((p) => ({ symbol: p.symbol, venue: positionVenue(p.symbol, p.priceCurrency) })) } : {}),
    heldBefore: (account, symbol, day, shown) => unitsOf(replay(stored
      .filter((s) => s.metadata.imported.date < day && !s.metadata.sources.some((x) => shown.has(x.id)))
      .map((s) => asPrinted(importedToLedger(s)))), account, symbol),
  });
  plan.normalized = normalized;
  diagnostics.push(...normalized.diagnostics);
  if (normalized.unknown.length)
    blockers.push(`${normalized.unknown.length} rows could not be classified`);
  // A listing conflict means units of two securities could be merged.
  if (normalized.diagnostics.some((d) => d.code === "SECURITY_CONFLICT"))
    blockers.push("A ticker could refer to two different securities");

  const { kept, vanished, toReplace, toCreate } = compare(report, normalized, stored, basis);
  /** This report shows an activity because it lies at least partly in its period, so that part is what a newer report has to cover. */
  const change = (account: string, traded: string, settled: string, rows: { id: string }[]) => ({
    rows, days: { accounts: [account], from: wanted.from && traded < wanted.from ? wanted.from : traded, to: wanted.to && settled > wanted.to ? wanted.to : settled },
  });
  const changes = [
    ...toCreate.map((a) => change(a.accountId, a.date, a.sources[0]!.settlementDate, a.sources)),
    ...[...toReplace, ...vanished].map(({ metadata: m }) => change(m.ndexAccount, m.imported.date, m.settlementDate, m.sources)),
  ];
  const howMany = (by: BatchRecord[], answer: boolean | null) => changes.filter((c) => isOutdated(by, c.days, c.rows) === answer).length;
  const [outdated, ahead, unclear] = [howMany(complete, true), howMany(unfinished, true), howMany(records, null)];
  // Leaving it out would also leave an import open that this report has to finish.
  if (outdated && outdated === changes.length && !unfinished.some((r) => r.summary.periodStart && replaces(wanted, coverageOf(r)))) return null;
  if (outdated)
    blockers.push(`${outdated} of these activities are missing or different in a newer report that you imported. ${ONE_REPORT}, and import that one instead`);
  else if (ahead)
    blockers.push(`${ahead} of these activities are missing or different in a newer report whose import is not finished. Finish it with that report, or undo it, before you import this one`);
  else if (unclear)
    blockers.push(`${unclear} of these activities differ from another report, and nothing shows which of the two NDEX printed last. Undo that import. ${ONE_REPORT}, and import that one`);
  else if (vanished.length)
    blockers.push(`NDEX no longer reports some activities that were imported earlier: ${list(vanished.map(nameOf))}. Undo that import. ${ONE_REPORT}, and import that one`);

  for (const s of kept) {
    const changed = edits(s);
    if (changed.length)
      diagnostics.push({
        severity: "info", code: "EDITED", accountId: s.metadata.ndexAccount,
        message: `An activity dated ${s.details.date.slice(0, 10)} was edited in Wealthfolio: ${changed.join(", ")}. Your edit is kept`,
      });
  }
  const contradicted = editedIn(toReplace, edits);
  if (contradicted.length) blockers.push(`This report changes activities that you edited in Wealthfolio. Take your edit back first: ${list(contradicted)}`);
  const outside = await linkedOutside(host, toReplace);
  if (outside.length)
    blockers.push(`This report changes transfers that are linked to other activities, which Wealthfolio would delete: ${list(outside.map(nameOf))}. ${UNLINK}`);

  Object.assign(plan, {
    toCreate, toReplace, alreadyPresent: kept.length, unfinished: stored.filter((s) => unfinished.some((r) => r.summary.id === s.metadata.batchId)).length,
    coversMore: complete.map(coverageOf).every((c) => !c.from || c.to! < wanted.to!),
  });
  plan.reconciliation = reconcile({ activity: report, normalized, positions: positions ?? undefined, stored: before });
  if (!normalized.unknown.length) {
    const result = [...stored.filter((s) => !toReplace.includes(s)).map(asSaved), ...toCreate.map(asPlanned)];
    const wrong = plan.reconciliation.ok && !blockers.length ? differences(report, result) : [];
    const [edited, misplaced] = [editedIn(stored, balanceEdits), otherListing(plan.reconciliation, known)];
    const failed = plan.reconciliation.groups.filter((g) => !passed(g)).map((g) => g.id);
    const hasEarlier = stored.some((s) => !kept.includes(s) && !toReplace.includes(s));
    if (failed.length || wrong.length)
      blockers.push([
        wrong.length ? `Wealthfolio would not match NDEX after this import: ${list(wrong)}` : "Balances or units do not reconcile with the reports",
        ...(misplaced.length ? [`An earlier import took ${misplaced.join(", ")} for the listing in the other country. Undo that import, then import one report that covers both periods, together with the position report`] : []),
        ...(edited.length ? [`You edited activities in Wealthfolio, which can cause this: ${list(edited)}`]
          : misplaced.length ? []
          : failed.includes("continuity") ? ["The opening cash is not what was imported up to then. Export a report that starts earlier"]
          // The report agrees with itself, so what it builds on does not.
          : hasEarlier && failed.every((id) => id.endsWith("-units")) ? [`Something before this report is missing or was changed. ${ONE_REPORT}, and import that one instead`] : []),
      ].join(". "));
  }
  return plan;
}

const ONE_REPORT = "Export one report from NDEX that covers both periods";
const list = (items: string[]): string => items.slice(0, 5).join("; ") + (items.length > 5 ? `; and ${items.length - 5} more` : "");
/** As Wealthfolio shows it, so that it can be found there. */
const nameOf = ({ details: d, metadata }: StoredActivity): string =>
  `${metadata.ndexAccount} ${d.date.slice(0, 10)} ${typeInWords(d.activityType)} ${d.assetSymbol && d.quantity ? `${d.quantity} ${d.assetSymbol}` : d.amount ?? ""}`.trim();
const editedIn = (stored: StoredActivity[], editsOf: typeof edits): string[] =>
  stored.flatMap((s) => { const changed = editsOf(s); return changed.length ? [`${nameOf(s)} (${changed.join(", ")})`] : []; });

/** An activity as Wealthfolio counts it and as it was imported, with the two dates that can decide in which report it appears. */
interface Booked { ledger: LedgerActivity; imported: LedgerActivity; traded: string; settled: string }
const asSaved = (s: StoredActivity): Booked =>
  ({ ledger: storedToLedger(s), imported: importedToLedger(s), traded: s.details.date.slice(0, 10), settled: s.metadata.settlementDate });
const asPlanned = (a: NormalizedActivity): Booked => ({ ledger: a, imported: a, traded: a.date, settled: a.sources[0]!.settlementDate });

/** Where the securities of earlier imports are listed. Read from Wealthfolio, so it is right after an undo or a reinstall too. */
const venuesOf = (stored: StoredActivity[]): KnownVenues => Object.fromEntries(stored.flatMap((s) => {
  const { security } = importedToLedger(s);
  return security ? [[venueKey(security.symbol, s.details.currency), security.venue]] : [];
}));

/** Tickers from earlier imports whose units the position report has under their other listing. */
function otherListing({ groups }: Reconciliation, known: KnownVenues): string[] {
  const off = new Map(groups.filter((g) => g.id === "household-units").flatMap((g) => g.checks).filter((c) => !c.ok).map((c) => [c.id, c.difference]));
  return Object.keys(known).map((key) => key.replace(/\|CAD$/, "")).filter((ticker) => {
    const [here, there] = (["CA", "US"] as const).map((venue) => off.get(securityKey({ symbol: ticker, venue })));
    return here && there && new Decimal(here).plus(there).isZero();
  });
}

/** Which of its two dates decides the report that a booking appears in. */
type Basis = "traded" | "settled";
type Dates = Record<Basis, string>;
const datesOf = ({ metadata: m }: StoredActivity): Dates => ({ traded: m.imported.date, settled: m.settlementDate });

/** NDEX does not say it, but a trade made just before a month-end settles after it, and the report that shows it tells. Null while none does. */
function basisOf(reports: (Coverage & { rows: Dates[] })[]): Basis | null {
  const some = (tells: (d: Dates, from: string, to: string) => boolean) => reports.some(({ from, to, rows }) => from && to && rows.some((d) => tells(d, from, to)));
  const byTrade = some((d, _, to) => d.traded <= to && d.settled > to);
  const bySettlement = some((d, from) => d.traded < from && d.settled >= from);
  return byTrade === bySettlement ? null : byTrade ? "traded" : "settled";
}

/** What was imported before this report starts. Only the right one of the two dates matches its opening cash to the cent in every account. */
function openingState(report: ActivityReport, saved: Booked[], basis: Basis | null): LedgerState {
  const openingDate = report.accounts.reduce((d, a) => (a.openingDate > d ? a.openingDate : d), "");
  const [traded, settled] = statesOn(saved, openingDate);
  const candidates = basis === "settled" ? [settled, traded] : [traded, settled];
  return candidates.find((c) => reconcileContinuity(report, c).checks.every((x) => x.ok)) ?? candidates[0]!;
}

/** Everything traded up to a date, and everything settled up to it, as NDEX counts them. */
function statesOn(booked: Booked[], date: string): [LedgerState, LedgerState] {
  const upTo = (day: "traded" | "settled") => replay(booked.filter((b) => b[day] <= date).map((b) => (b.imported.type === "SPLIT" ? asPrinted(b.imported) : b.ledger)));
  return [upTo("traded"), upTo("settled")];
}

/** What does not agree with the report's closing cash, or with the units that NDEX printed for everything imported. */
function differences(report: ActivityReport, booked: Booked[]): string[] {
  const zero = new Decimal(0);
  const states = statesOn(booked, report.header.periodEnd!);
  const closes = (s: LedgerState) => report.accounts.every((a) => (s.cash.get(a.accountId) ?? zero).eq(a.closingCash));
  const state = states.find(closes) ?? states[0];
  const [now, printed] = [replay(booked.map((b) => b.ledger)), replay(booked.map((b) => asPrinted(b.imported)))];
  return report.accounts.flatMap((a) => {
    const cash = state.cash.get(a.accountId) ?? zero;
    return [
      ...(cash.eq(a.closingCash) ? [] : [`${a.accountId} has cash of ${cash.toFixed()} instead of ${a.closingCash}`]),
      ...[...(printed.units.get(a.accountId) ?? [])].flatMap(([key, units]) => {
        const held = now.units.get(a.accountId)?.get(key) ?? zero;
        return held.eq(units) ? [] : [`${a.accountId} has ${held.toFixed()} units of ${securityLabel(key)} instead of ${units.toFixed()}`];
      }),
    ];
  });
}

/** What of the earlier imports this report repeats, no longer shows or shows differently, and what it adds. */
function compare(report: ActivityReport, normalized: NormalizationResult, stored: StoredActivity[], basis: Basis | null) {
  const signature = (rows: { id: string }[]) => rows.map((r) => r.id).sort().join(",");
  const wanted = new Map(normalized.activities.map((a) => [a.id, a]));
  /** A transfer's other side, or its book cost, can come only in a later report. A shorter one takes neither away. */
  const isKept = (a: NormalizedActivity | undefined, s: StoredActivity) => a !== undefined && signature(a.sources) === signature(s.metadata.sources)
    && (a.flow !== "internal" || s.metadata.flow === "internal")
    && (a.unitPrice === undefined || s.metadata.imported.unitPrice !== undefined || edits(s).length > 0)
    // The units held before a split decide its ratio, and NDEX can add some of them later.
    && (a.type !== "SPLIT" || a.amount === s.metadata.imported.amount);
  const inReport = new Set([
    ...normalized.activities.flatMap((a) => a.sources), ...normalized.memos.flatMap((m) => m.sources), ...normalized.unknown,
  ].map((s) => s.id));
  const [kept, toReplace, vanished]: [StoredActivity[], StoredActivity[], StoredActivity[]] = [[], [], []];
  for (const s of stored) {
    if (isKept(wanted.get(s.id), s)) kept.push(s);
    else if (s.metadata.sources.some((x) => inReport.has(x.id))) toReplace.push(s);
    else if (isDue(report, s, basis)) vanished.push(s);
  }
  const present = new Set(kept.map((s) => s.id));
  return { kept, toReplace, vanished, toCreate: normalized.activities.filter((a) => !present.has(a.id)) };
}

/** Whether this report would show it if NDEX still had it. Both dates have to lie in its period as long as nothing tells which one counts. */
const isDue = ({ header: { periodStart: from, periodEnd: to } }: ActivityReport, s: StoredActivity, basis: Basis | null): boolean =>
  from !== null && to !== null && (basis ? [datesOf(s)[basis]] : Object.values(datesOf(s))).every((d) => d >= from && d <= to);

const UNLINK = 'Choose "Unlink transfer" for them in Wealthfolio first';

/** Wealthfolio deletes both sides of a linked transfer. Returns those whose other side is not among these activities. */
async function linkedOutside(host: ImportHost, activities: StoredActivity[]): Promise<StoredActivity[]> {
  const ids = new Set(activities.map((s) => s.details.id));
  const outside: StoredActivity[] = [];
  for (const s of activities.filter(isTransfer)) {
    const partner = await partnerOf(host, s.details.id);
    if (partner && !ids.has(partner)) outside.push(s);
  }
  return outside;
}
const isTransfer = (s: StoredActivity): boolean => s.details.activityType.startsWith("TRANSFER");

export type Progress = (step: string) => void;

export interface ImportOutcome {
  batch: BatchSummary;
  /** Read back from Wealthfolio after the import. */
  verified: boolean;
}

export async function commitImport(
  host: ImportHost, plan: ImportPlan, progress: Progress = () => {}, now = new Date(),
): Promise<ImportOutcome> {
  if (plan.blockers.length) throw new Error(plan.blockers[0]);
  const record: BatchRecord = {
    summary: {
      id: `${now.toISOString().replace(/[-:.TZ]/g, "")}`, createdAt: now.toISOString(), status: "running",
      periodStart: plan.activity?.report.header.periodStart ?? null,
      periodEnd: (plan.activity?.report ?? plan.snapshots[0] ?? plan.documents.flatMap((d) => d.sections)[0])?.header.periodEnd ?? null,
      imported: 0, alreadyPresent: plan.alreadyPresent, replaced: plan.toReplace.length, problems: [],
    },
    documents: plan.documents.flatMap((d) => d.sections.map((s) => ({ kind: s.kind, sha256: d.sha256, createdOn: s.header.createdOn }))),
    accounts: {}, active: [...new Set(plan.normalized?.activities.map((a) => a.accountId))],
    // Without their text: the record has to stay below Wealthfolio's limit, however many there are.
    memos: (plan.normalized?.memos ?? []).map((m) => ({ reason: m.reason, rows: m.sources.map((r) => ({ id: r.id, page: r.page, row: r.rowOnPage })) })),
    snapshots: await currentSnapshots(host, plan.snapshots), finished: [],
  };
  const { summary } = record;
  let stored: StoredActivity[] = [];
  let writing = false;
  try {
    if (plan.activity && plan.normalized) {
      progress("Preparing accounts");
      const accountIds = await ensureAccounts(host, plan.accounts);
      record.accounts = Object.fromEntries(accountIds);
      const drafts = plan.toCreate.map((a) => {
        const comment = notesOn(plan.toReplace, a);
        return { ...toImportRow(a, accountIds.get(a.accountId)!, summary.id, plan.activity!.sha256), ...(comment ? { comment } : {}) };
      });

      progress("Looking up exchanges");
      const rows = await withExchanges(host, drafts);
      progress("Checking activities with Wealthfolio");
      const checked = rows.length ? await host.activities.checkImport(rows) : [];
      // A replaced activity still exists here, so it may be reported as a duplicate.
      const rejected = checked.filter((r) => r.errors && Object.keys(r.errors).length);
      if (rejected.length) throw new Error(`Wealthfolio rejected ${rejected.length} activities. ${describe(rejected)}`);

      await saveReplaced(host, summary.id, plan.toReplace.map(rebuildRow));
      // From here on an interruption can be undone from this record.
      await saveBatch(host, record);
      writing = true;
      if (plan.toReplace.length) {
        progress("Replacing corrected activities");
        await removeActivities(host, plan.toReplace.map((s) => s.details.id));
      }
      if (checked.length) {
        progress(`Importing ${checked.length} activities`);
        summary.imported = (await host.activities.import(checked)).summary.imported;
      }

      // Includes this import, which is still running. A pair that was unlinked by hand after its import finished stays that way.
      const unfinished = await unfinishedBatches(host);
      stored = (await readAccounts(host, await host.accounts.getAll())).stored;
      summary.problems.push(...await linkTransfers(host, stored, (s) => unfinished.has(s.metadata.batchId), progress));

      progress("Verifying what was saved");
      summary.problems.push(...await verify(host, plan.activity.report, plan.normalized, accountIds));
    } else {
      await saveBatch(host, record);
      writing = true;
    }
    await saveSnapshots(host, plan.snapshots);
    const finished = summary.problems.length ? [] : (await finishedWith(host, covered(plan))).filter((r) => r.summary.id !== summary.id);
    if (finished.length) {
      record.finished = finished.map((r) => ({ ...r.summary }));
      await saveBatch(host, record);
    }
    for (const other of finished) {
      const imported = stored.filter((s) => s.metadata.batchId === other.summary.id).length;
      Object.assign(other.summary, { status: "complete", imported, problems: ["Finished by a later import"] });
      await saveBatch(host, other);
    }
    summary.status = summary.problems.length ? "failed" : "complete";
    await saveBatch(host, record);
    return { batch: summary, verified: summary.problems.length === 0 };
  } catch (error) {
    if (writing) {
      summary.status = "failed";
      summary.problems.push(error instanceof Error ? error.message : String(error));
      await saveBatch(host, record);
    }
    throw error;
  }
}

/** What you wrote on the activities that this one replaces. */
const notesOn = (replaced: StoredActivity[], a: NormalizedActivity): string => replaced
  .filter((s) => s.metadata.sources.some((x) => a.sources.some((y) => x.id === y.id))).flatMap((s) => s.details.comment ?? []).join("\n");

/**
 * Wealthfolio looks up the exchange of every row that has none, online, even
 * when thousands of rows share a few tickers. This asks once per ticker. A
 * ticker it cannot find stays as it is, and the full check reports it.
 */
async function withExchanges(host: ImportHost, rows: ActivityImport[]): Promise<ActivityImport[]> {
  const missing = new Map(rows.filter((r) => r.symbol && !r.exchangeMic).map((r) => [r.symbol!, r]));
  if (!missing.size) return rows;
  const found = new Map((await host.activities.checkImport([...missing.values()]))
    .flatMap((r) => (r.symbol && r.exchangeMic ? [[r.symbol, r.exchangeMic] as const] : [])));
  return rows.map((r) => {
    const exchangeMic = r.exchangeMic ? undefined : found.get(r.symbol ?? "");
    return exchangeMic ? { ...r, exchangeMic } : r;
  });
}

/**
 * Links every transfer between your own accounts that has a wanted leg. Returns what went wrong.
 * Wealthfolio links transfers itself while importing, by day and amount only, so wrong links
 * between wanted legs are taken apart. No other link is touched.
 */
async function linkTransfers(
  host: ImportHost, stored: StoredActivity[], wanted: (leg: StoredActivity) => boolean, progress: Progress,
): Promise<string[]> {
  const problems: string[] = [];
  const groups = new Map<string, StoredActivity[]>();
  for (const s of stored) {
    const g = s.metadata.transferGroup;
    if (g) groups.set(g, [...(groups.get(g) ?? []), s]);
  }
  const pending = [...groups].filter(([, legs]) => legs.some(wanted));
  const ours = new Set(stored.filter(wanted).map((s) => s.details.id));
  for (const { details: { id } } of stored.filter((s) => wanted(s) && isTransfer(s) && !s.metadata.transferGroup)) {
    const partner = await partnerOf(host, id);
    if (partner && ours.has(partner)) await host.activities.unlinkTransfer(id, partner);
  }
  let done = 0;
  for (const [, legs] of pending) {
    if (done++ % 25 === 0) progress(`Linking transfers (${done} of ${pending.length})`);
    if (legs.length !== 2) {
      problems.push(`A transfer dated ${legs[0]!.details.date.slice(0, 10)} has ${legs.length} saved legs instead of 2`);
      continue;
    }
    const [a, b] = legs.map((l) => l.details.id) as [string, string];
    if (await freeToLink(host, a, b, ours)) await host.activities.linkTransfer(a, b);
    else if (await partnerOf(host, a) !== b)
      problems.push(`A transfer dated ${legs[0]!.details.date.slice(0, 10)} is linked to an activity that this import did not make. ${UNLINK}`);
  }
  return problems;
}

async function partnerOf(host: ImportHost, id: string): Promise<string | null> {
  const pair = await host.activities.getTransferPair(id);
  return pair && (pair.transferIn.id === id ? pair.transferOut.id : pair.transferIn.id);
}

/** Takes these two legs out of other links. False if one stays linked. */
async function freeToLink(host: ImportHost, a: string, b: string, ours: Set<string>): Promise<boolean> {
  for (const [leg, other] of [[a, b], [b, a]] as const) {
    const partner = await partnerOf(host, leg);
    if (partner === other || (partner && !ours.has(partner))) return false;
    if (partner) await host.activities.unlinkTransfer(leg, partner);
  }
  return true;
}

/** Compares what Wealthfolio now holds with the report. */
async function verify(host: ImportHost, report: ActivityReport, normalized: NormalizationResult, accountIds: Map<string, string>): Promise<string[]> {
  const ids = new Set(accountIds.values());
  const { stored } = await readAccounts(host, (await host.accounts.getAll()).filter((a) => ids.has(a.id)));
  const [saved, all] = [new Set(stored.map((s) => s.id)), normalized.activities];
  const missing = all.filter((a) => !saved.has(a.id)).length;
  const drafts = stored.filter((s) => s.details.status && s.details.status !== "POSTED").length;
  return [
    ...(missing ? [`${missing} of ${all.length} activities were not imported`] : []),
    ...(drafts ? [`Wealthfolio saved ${drafts} activities as drafts, so they do not count yet`] : []), ...differences(report, stored.map(asSaved)),
  ];
}

/** Removes one import and puts back whatever it replaced. Newest import first. */
export async function undoImport(host: ImportHost, batchId: string, progress: Progress = () => {}): Promise<BatchSummary> {
  const active = (await listBatches(host)).filter((b) => b.status !== "undone");
  const latest = active[active.length - 1];
  if (latest?.id !== batchId) throw new Error("Undo the most recent import first");
  const record = await readBatch(host, batchId);
  if (!record) throw new Error("The record of this import is missing");
  const accounts = await host.accounts.getAll(true);
  // Their activities cannot be read or removed, and would come back with the account.
  const archived = accounts.filter((a) => a.isArchived && record.active.some((id) => record.accounts[id] === a.id));
  if (archived.length) throw new Error(`${archived.map((a) => a.name).join(", ")}: archived in Wealthfolio, so this import cannot be undone there. Restore it in Wealthfolio's settings first`);
  const allReplaced = await readReplaced(host, record.summary);
  const replaced = allReplaced.filter((r) => accounts.some((a) => a.id === r.accountId));

  progress("Finding this import's activities");
  const { stored } = await readAccounts(host, accounts);
  const mine = stored.filter((s) => s.metadata.batchId === batchId);
  const edited = mine.filter((s) => edits(s).length).length;
  progress("Checking linked transfers");
  const outside = await linkedOutside(host, mine);
  if (outside.length)
    throw new Error(`Some of its transfers are linked to activities that it did not import, and Wealthfolio would delete those too: ${list(outside.map(nameOf))}. ${UNLINK}`);
  // From here on part of it can be missing, so it must not look complete if this is cut off.
  Object.assign(record.summary, { status: "undoing", problems: [] });
  await saveBatch(host, record);
  progress(`Removing ${mine.length} activities`);
  await removeActivities(host, mine.map((s) => s.details.id));
  if (replaced.length) {
    progress("Restoring replaced activities");
    const existing = new Set(stored.filter((s) => s.metadata.batchId !== batchId).map((s) => s.id));
    const missing = replaced.filter((r) => !existing.has(r.sourceRecordId!));
    if (missing.length) {
      const result = await host.activities.import(missing);
      if (result.summary.imported !== missing.length) throw new Error("Some replaced activities could not be restored");
    }
  }
  for (const s of [...record.snapshots].reverse())
    await (s.previous === null ? host.storage.delete(s.key) : host.storage.set(s.key, s.previous));
  for (const summary of record.finished) {
    const other = await readBatch(host, summary.id);
    if (other) await saveBatch(host, { ...other, summary });
  }

  const { stored: left } = await readAccounts(host, await host.accounts.getAll());
  const restored = new Set(replaced.map((r) => r.sourceRecordId));
  const problems = await linkTransfers(host, left, (s) => restored.has(s.id), progress);
  const remaining = left.filter((s) => s.metadata.batchId === batchId).length;
  if (remaining) throw new Error(`${remaining} activities could not be removed`);
  record.summary.status = "undone";
  record.summary.problems = [
    ...(edited ? [`${edited} of the removed activities had been edited in Wealthfolio`] : []),
    ...(replaced.length < allReplaced.length ? [`${allReplaced.length - replaced.length} earlier activities were not put back, because their account was deleted`] : []),
    ...problems,
  ];
  await saveBatch(host, record);
  return record.summary;
}

async function removeActivities(host: ImportHost, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const result = await host.activities.saveMany({ deleteIds: ids });
  if (result.errors.length) throw new Error(`${result.errors.length} activities could not be removed`);
}

export async function readAccounts(host: Pick<ImportHost, "activities">, accounts: Account[]) {
  const stored: StoredActivity[] = [];
  const foreign: ActivityDetails[] = [];
  for (const account of accounts)
    for (const details of await host.activities.getAll(account.id)) {
      const mine = readStored(details);
      if (mine) stored.push(mine);
      else foreign.push(details);
    }
  return { stored, foreign };
}

const unitsOf = (state: LedgerState, account: string, symbol: string): string =>
  [...(state.units.get(account) ?? [])]
    .filter(([key]) => key.slice(0, key.lastIndexOf("@")) === symbol)
    .reduce((s, [, units]) => s.plus(units), new Decimal(0)).toFixed();

/** Turns a saved activity back into an import row, keeping its original batch. */
function rebuildRow(s: StoredActivity): ActivityImport {
  const d = s.details;
  return {
    accountId: d.accountId, currency: d.currency,
    activityType: d.activityType, ...(d.subtype ? { subtype: d.subtype } : {}), date: d.date.slice(0, 10),
    ...(d.assetId ? { assetId: d.assetId, symbol: d.assetSymbol } : { symbol: "" }),
    ...(d.exchangeMic ? { exchangeMic: d.exchangeMic } : {}),
    quantity: d.quantity, unitPrice: d.unitPrice, amount: d.amount, fee: d.fee, tax: d.tax ?? null,
    ...(d.activityType.startsWith("TRANSFER") ? { isExternal: !s.metadata.transferGroup } : {}),
    ...(d.description ? { description: d.description } : {}), ...(d.comment ? { comment: d.comment } : {}),
    sourceRecordId: s.id, metadata: s.metadata as unknown as Record<string, unknown>, isValid: true, isDraft: false,
  };
}

function describe(rejected: ActivityImport[]): string {
  const reasons = new Map<string, Set<string>>();
  for (const r of rejected)
    for (const message of Object.values(r.errors ?? {}).flat())
      reasons.set(message, (reasons.get(message) ?? new Set()).add(r.symbol ?? r.activityType));
  return [...reasons].slice(0, 3).map(([m, who]) => `${[...who].slice(0, 8).join(", ")}: ${m}`).join(" ");
}
