import Decimal from "decimal.js";
import type { Account, ActivityDetails, ActivityImport } from "@wealthfolio/addon-sdk";
import { SHORTENED } from "../ingestion/activity-report";
import type { ActivityReport, Diagnostic, GainsReport, ParsedDocument, PositionReport } from "../ingestion/types";
import { fingerprintRows } from "../normalization/fingerprint";
import { normalize } from "../normalization/normalize";
import { importAgain, venueKey, type KnownVenues } from "../normalization/securities";
import { securityKey, securityLabel, type NormalizationResult, type NormalizedActivity } from "../normalization/types";
import { costOfUnits, findCosts, tracePrinted, type CostOf } from "../reconciliation/book-cost";
import { asPrinted, replay, type LedgerActivity, type LedgerState } from "../reconciliation/ledger";
import { passed, positionVenue, reconcile, type Reconciliation } from "../reconciliation/reconcile";
import { activityCount, count } from "../words";
import { areShortened, ensureAccounts, importedAccounts, planAccounts, usesAverageCost, type AccountPlan } from "./accounts";
import {
  coverageOf, covers, currentSnapshots, enteredUntil, finishedWith, goneAccounts, isNewer, isSnapshot, keptRecords, knowsMore, listBatches, readBatch, readReplaced, replaces,
  saveBatch, saveReplaced, saveSnapshots, unfinishedBatches, unsavedSnapshots,
  type BatchRecord, type BatchSummary, type Coverage, type PrintedCoverage, type SnapshotReport,
} from "./batches";
import type { ImportHost } from "./host";
import { balanceEdits, edits, importedToLedger, listingsOf, readStored, storedToLedger, toImportRow, typeInWords, type StoredActivity, type StoredMetadata } from "./mapping";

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
  /** Security key -> its exchange in Wealthfolio. */
  listings: Map<string, string>;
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
  activity: null, normalized: null, accounts: [], toCreate: [], alreadyPresent: 0, unfinished: 0, coversMore: false, toReplace: [], listings: new Map(), reconciliation: null, diagnostics: [], blockers: [],
});

/** Works out exactly what an import would do. Reads only. */
export async function planImport(host: ImportHost, documents: ParsedDocument[]): Promise<ImportPlan> {
  const diagnostics = documents.flatMap((d) => d.diagnostics);
  const blockers: string[] = [];
  const sections = documents.flatMap((d) => d.sections);
  const activities = documents.flatMap((d) =>
    d.sections.flatMap((s) => (s.kind === "activity" ? [{ report: s, sha256: d.sha256 }] : [])));
  const gains = documents.flatMap((d) =>
    d.sections.flatMap((s) => (s.kind === "realized-gains" || s.kind === "unrealized-gains" ? [{ report: s, sha256: d.sha256 }] : [])));
  if (activities.length > 1) blockers.push("Import one Client Activity Report at a time");
  const lists = sections.filter((s) => s.kind === "position").filter((s) => s.header.currency === "CAD");
  // Only one from the last day of the activity report can be compared with it.
  const positions = lists.find((s) => s.header.periodEnd === activities[0]?.report.header.periodEnd) ?? lists[0] ?? null;
  const { unsaved: snapshots, older, conflicts } = await unsavedSnapshots(host, sections.filter(isSnapshot));
  // NDEX can shorten this number too. Then only its last three characters can be compared.
  const households = sections.flatMap((s) => s.header.householdId ?? []);
  const inFull = households.filter((id) => !areShortened([id.replace("-", "")], []));
  for (const c of conflicts)
    diagnostics.push({
      severity: "error", code: "CONFLICTING_REPORTS",
      message: `Two ${c.kind === "ror-summary" ? "return summaries" : `${c.kind} reports`} for ${c.header.periodEnd} show different figures`,
    });
  if (new Set(inFull).size > 1 || new Set(households.map((id) => id.slice(-3))).size > 1) blockers.push("These reports belong to different households");
  // Everything here is calculated in Canadian dollars, so figures in another currency could never be read back.
  for (const s of sections)
    if (isSnapshot(s) && s.header.currency !== "CAD")
      blockers.push(`The ${s.kind === "position" ? "position" : "return"} report is in ${s.header.currency ?? "an unknown currency"}. Export it from NDEX in CAD`);
  if (diagnostics.some((d) => d.severity === "error"))
    blockers.push("A report has a problem listed below. Nothing is imported until it is resolved");

  const isUnreadable = diagnostics.some((d) => d.code === "UNREADABLE_REPORT");
  const changes = activities[0] ? await planActivities(host, activities[0], positions, gains, isUnreadable) : nothing();
  for (const { kind, header } of [...older, ...(changes ? [] : [activities[0]!.report])])
    diagnostics.push({
      severity: "info", code: "OLDER_REPORT",
      message: `This ${kind === "activity" ? "activity report" : kind === "position" ? "position report" : "return report"} for ${header.periodEnd} is older than one that you imported. Nothing is taken from it`,
    });
  const plan = changes ?? nothing();
  // Everything else that could be said would only follow from this.
  if (plan.blockers.includes(SHORTENED)) return { ...nothing(), documents, snapshots: [], finishes: 0, blockers: [SHORTENED] };
  if (gains.length && !plan.activity)
    diagnostics.push({
      severity: "warning", code: "GAINS_ALONE",
      message: "NDEX's gains reports only add costs to what a new Client Activity Report shows, so nothing is taken from these. To use them, export all three again, and drop them in together",
    });
  return {
    ...plan, documents, snapshots, finishes: (await finishedWith(host, covered(plan), sections.filter(isSnapshot))).length,
    diagnostics: [...diagnostics, ...plan.diagnostics], blockers: [...blockers, ...plan.blockers],
  };
}

const covered = ({ activity }: ActivityPlan): PrintedCoverage => ({
  sha256: activity?.sha256, createdOn: activity?.report.header.createdOn,
  accounts: activity?.report.accounts.map((a) => a.accountId) ?? [], from: activity?.report.header.periodStart ?? null, to: activity?.report.header.periodEnd ?? null,
});

/** What a report would add, or change in what an earlier import saved. */
interface Change { days: Coverage; rows: { id: string }[]; savedBy?: string | undefined }

/** Compares an activity report with what was imported before. Null when all it says differently was corrected since. */
async function planActivities(
  host: ImportHost, activity: NonNullable<ActivityPlan["activity"]>, positions: PositionReport | null, gains: Gains[], isUnreadable: boolean,
): Promise<ActivityPlan | null> {
  const { report, sha256 } = activity;
  const plan: ActivityPlan = { ...nothing(), activity };
  const { diagnostics, blockers } = plan;
  const records = await keptRecords(host);
  const isComplete = (r: BatchRecord) => r.summary.status === "complete";
  const [complete, unfinished] = [records.filter(isComplete), records.filter((r) => !isComplete(r))];
  /** Whether one of these imports holds a newer report with these days or rows. Null when that is unclear. */
  const isOutdated = (by: BatchRecord[], { days, rows, savedBy }: Change): boolean | null => {
    const newer = by.filter((r) => covers(coverageOf(r), days) || r.memos.some((m) => m.rows.some((x) => rows.some((y) => x.id === y.id)))).flatMap((r) => {
      const other = coverageOf(r);
      if (!other.sha256 || other.sha256 === sha256) return [];
      const knows = knowsMore(other, wanted);
      // One that is not finished can still lack what its report shows, so an earlier month that was printed after it may add that.
      return [isComplete(r) || savedBy === r.summary.id ? knows : knows && isNewer(other.createdOn, wanted.createdOn)];
    });
    return newer.includes(true) || (newer.includes(null) ? null : false);
  };
  const wanted = covered(plan);
  if (isOutdated(complete, { days: wanted, rows: [] })) return null;

  const all = await host.accounts.getAll(true);
  const open = all.filter((a) => !a.isArchived);
  const { stored: everything, foreign } = await readAccounts(host, open);
  const { idOf, gone } = importedAccounts(records, all, everything);
  // They would pass for new accounts, and everything would come in a second time.
  if (areShortened(wanted.accounts, [...idOf.keys()])
    || gains.some(({ report: r }) => areShortened((r.kind === "realized-gains" ? r.sales : r.holdings).map((x) => x.accountId), wanted.accounts))) return { ...plan, blockers: [SHORTENED] };
  plan.accounts = planAccounts(report.accounts, all, idOf);
  const lost = gone.filter((id) => wanted.accounts.includes(id));
  if (lost.length) blockers.push(goneAccounts(lost));
  for (const a of plan.accounts) if (a.problem && !lost.includes(a.ndexId)) blockers.push(`${a.name}: ${a.problem}`);
  const moved = everything.filter((s) => s.details.accountId !== idOf.get(s.metadata.ndexAccount));
  const { from } = wanted;
  const firstDay = records.flatMap((r) => r.summary.periodStart ?? []).sort()[0];
  // Reinstalling the add-on loses its records. Then a report starts too late when it lacks an activity from before its first day, or a part of one.
  const lacksEarlier = (day: string) => {
    const here = new Set(fingerprintRows(report).map((r) => r.id));
    return everything.some((s) => Object.values(datesOf(s)).some((d) => d < day) && !s.metadata.sources.every((x) => here.has(x.id)));
  };
  if (from && (firstDay ? from > firstDay : lacksEarlier(from)))
    blockers.push(`This report starts on ${from}. Export it again from ${firstDay ?? "the day your accounts were opened, for the whole household"}, because NDEX can still change older activities`);
  if (moved.length)
    blockers.push(`Some imported activities were moved to another account in Wealthfolio, so its accounts no longer match NDEX's. Move them back first: ${list(moved.map(nameOf))}`);
  // Every other difference would only follow from these.
  if (blockers.length) return plan;

  const otherCost = plan.accounts.filter((a) => a.existing && !usesAverageCost(a.existing)).length;
  if (otherCost)
    diagnostics.push({
      severity: "warning", code: "COST_METHOD",
      message: `Weighted average cost (WAC), the basis for Canadian gains, is not set for ${count(otherCost, "existing account")}. Change it in the account settings`,
    });
  const others = foreign.filter((d) => plan.accounts.some((a) => a.existing?.id === d.accountId)).length;
  if (others)
    diagnostics.push({
      severity: "warning", code: "OTHER_ACTIVITIES",
      message: `These accounts also have ${activityCount(others)} from elsewhere, which this add-on leaves alone and does not reconcile`,
    });
  const stored = everything.filter((s) => wanted.accounts.includes(s.metadata.ndexAccount));
  const basis = basisOf([
    { ...wanted, rows: report.accounts.flatMap((a) => a.rows).map((r) => ({ traded: r.tradeDate, settled: r.settlementDate })) },
    ...records.map((r) => ({ ...coverageOf(r), rows: everything.filter((s) => s.metadata.batchId === r.summary.id).map(datesOf) })),
  ]);
  const known = venuesOf(everything);
  const normalized = normalize(report, {
    knownVenues: known,
    // This report can lack the other side's account.
    paired: new Map(everything.flatMap(({ id, metadata: { transferGroup: out } }) => (out && out !== id ? [[id, out], [out, id]] as const : []))),
    ...(positions?.header.periodEnd === report.header.periodEnd
      ? { listed: positions!.positions.map((p) => ({ symbol: p.symbol, venue: positionVenue(p.symbol, p.priceCurrency) })) } : {}),
    heldBefore: (account, symbol, day, shown) => unitsOf(replay(stored
      .filter((s) => s.metadata.imported.date < day && !s.metadata.sources.some((x) => shown.has(x.id)))
      .map((s) => asPrinted(importedToLedger(s)))), account, symbol),
  });
  plan.normalized = normalized;
  diagnostics.push(...normalized.diagnostics);
  if (normalized.unknown.length)
    blockers.push(`${count(normalized.unknown.length, "row")} could not be classified`);
  // A listing conflict means units of two securities could be merged.
  if (normalized.diagnostics.some((d) => d.code === "SECURITY_CONFLICT"))
    blockers.push("A ticker could refer to two different securities");
  const shown = new Set([...[...normalized.activities, ...normalized.memos].flatMap((x) => x.sources), ...normalized.unknown].map((r) => r.id));
  const isShown = (s: StoredActivity) => s.metadata.sources.some((x) => shown.has(x.id));

  // Wealthfolio has the cost of a transfer that you linked to another account of yours from there.
  const linked = new Set((await linkedOutside(host, stored.filter((s) => s.metadata.flags?.includes("MISSING_COST")))).map((s) => s.id));
  const printed = printedCosts(gains, report.header.periodEnd);
  const trace = tracePrinted(normalized.activities, printed);
  // An import that was cut off can have taken an activity out before it put the new one in.
  const takenOut = (await cutOff(host)).map((r) => ({ id: r.sourceRecordId!, metadata: r.metadata as unknown as StoredMetadata }));
  const settled = new Map([...takenOut, ...stored].flatMap(({ id, metadata: { costSource: source, imported } }) => (source ? [[id, { price: imported.unitPrice!, source }] as const] : [])));
  // The list of what is held shows whether NDEX has entered more since it printed the activity report, and that would change its averages.
  const costs = printed.isComplete ? findCosts(normalized, trace, settled) : null;
  for (const a of normalized.activities) {
    if (!a.flags.includes("MISSING_COST") || linked.has(a.id)) continue;
    // One that was settled before stays, also when the activity changes because the other side of the transfer turns up.
    const found = costs?.get(a.id) ?? settled.get(a.id);
    if (found) Object.assign(a, { unitPrice: found.price, costSource: found.source, flags: a.flags.map((f) => (f === "MISSING_COST" ? "DERIVED_COST" : f)) });
  }

  /** NDEX can correct a cost, and then the one from the newer report counts. */
  const isLaterCost = (a: NormalizedActivity, { metadata: m }: StoredActivity): boolean => {
    const source = a.costSource && gains.find((g) => g.report.kind === a.costSource!.report && g.sha256 === a.costSource!.sha256);
    const [kind, file] = m.costSource ? [m.costSource.report, m.costSource.sha256] : ["activity", m.documentSha256];
    // The cost can come from an earlier import than the activity.
    const before = records.flatMap((r) => r.documents.filter((d) => d.kind === kind && d.sha256 === file).map((d) => ({ ...coverageOf(r), createdOn: d.createdOn })));
    return before.length > 0 && before.every((c) => knowsMore({ ...wanted, createdOn: (source?.report ?? report).header.createdOn }, c) === true);
  };
  const { kept, vanished, toReplace, toCreate } = compare(report, normalized, stored, basis, isShown, isLaterCost);
  /** This report shows an activity because it lies at least partly in its period, so that part is what a newer report has to cover. */
  const change = (account: string, traded: string, settled: string, rows: { id: string }[], savedBy?: string): Change => ({
    rows, savedBy, days: { accounts: [account], from: wanted.from && traded < wanted.from ? wanted.from : traded, to: wanted.to && settled > wanted.to ? wanted.to : settled },
  });
  const changes = [
    ...toCreate.map((a) => change(a.accountId, a.date, a.sources[0]!.settlementDate, a.sources)),
    ...[...toReplace, ...vanished].map(({ metadata: m }) => change(m.ndexAccount, m.imported.date, m.settlementDate, m.sources, m.batchId)),
  ];
  const those = (by: BatchRecord[], answer: boolean | null) => changes.filter((c) => isOutdated(by, c) === answer);
  const [outdated, ahead, unclear] = [those(complete, true), those(unfinished, true), those(records, null)];
  // Leaving it out would also leave an import open that this report has to finish.
  if (outdated.length && outdated.length === changes.length && !unfinished.some((r) => r.summary.periodStart && replaces(wanted, coverageOf(r)))) return null;
  if (outdated.length)
    blockers.push(`Some of these activities are missing or different in a newer report that you imported. ${ONE_REPORT}, and import that one instead`);
  else if (ahead.length)
    blockers.push(`Some of these activities are missing or different in a newer report whose import is not finished. Finish it with that report, or undo it, before you import this one`);
  else if (unclear.length)
    blockers.push(`Some of these activities differ from another report, and nothing shows which of the two NDEX printed last. Undo that import. ${ONE_REPORT}, and import that one`);
  else if (vanished.length)
    blockers.push(`This report lacks activities that were imported earlier: ${list(vanished.map(nameOf))}. Export it again, with its end on "Current Date". If they are still missing, NDEX took them back: delete them in Wealthfolio, then drop the report in again`);

  for (const s of kept) {
    const changed = edits(s);
    if (changed.length)
      diagnostics.push({
        severity: "info", code: "EDITED", accountId: s.metadata.ndexAccount,
        message: `An activity dated ${s.details.date.slice(0, 10)} was edited in Wealthfolio: ${changed.join(", ")}. Your edit is kept`,
      });
  }
  const derived = toCreate.filter((a) => a.flags.includes("DERIVED_COST")).length;
  if (derived)
    diagnostics.push({
      severity: "info", code: "DERIVED_COST",
      message: `The activity report does not show the cost of ${count(derived, "transfer")} of securities. NDEX's gains reports do, so the book cost is worked out from those`,
    });
  const costless = [
    ...toCreate.filter((a) => a.flags.includes("MISSING_COST")).map((a) => inWords(a.accountId, a.date, a.type, a.quantity, a.security!.symbol)),
    ...stored.filter((s) => s.metadata.flags?.includes("MISSING_COST") && !toReplace.includes(s) && !linked.has(s.id) && new Decimal(s.details.unitPrice ?? 0).isZero()).map(nameOf),
  ];
  if (costless.length) {
    // Reports of other days can leave a cost open that the right ones settle. What NDEX enters after this period only shows in later ones.
    const isAllThere = isUnreadable || (printed.isComplete && printed.salesFrom! <= from!);
    diagnostics.push({
      severity: "warning", code: "MISSING_COST",
      message: `There is no book cost for ${count(costless.length, "transfer")} of securities. Wealthfolio counts those units as costing nothing, so gains are overstated. ${
        isAllThere ? `NDEX's gains reports do not settle it yet, but later ones may. If you know what one unit had cost, enter it after the import, under Cost Basis in Wealthfolio: ${list(costless)}`
          : `Choose Cancel. Export all of these reports again, together with NDEX's Realized and Unrealized Gain and Loss Reports. Start the activity report and the realized gains on ${from}, and leave their end on "Current Date"`}`,
    });
  }
  const contradicted = editedIn(toReplace, edits);
  if (contradicted.length) blockers.push(`This report changes activities that you edited in Wealthfolio. Take your edit back, or delete them there, then drop this report in again: ${list(contradicted)}`);
  const outside = await linkedOutside(host, toReplace);
  if (outside.length)
    blockers.push(`This report changes transfers that are linked to other activities, which Wealthfolio would delete: ${list(outside.map(nameOf))}. ${UNLINK}`);

  Object.assign(plan, {
    toCreate, toReplace, listings: listingsOf(everything), alreadyPresent: kept.length, unfinished: stored.filter((s) => unfinished.some((r) => r.summary.id === s.metadata.batchId)).length,
    coversMore: complete.map(coverageOf).every((c) => !c.from || c.to! < wanted.to! || enteredUntil(c) < enteredUntil(wanted)),
  });
  const saved = new Map(stored.filter((s) => !toReplace.includes(s)).map((s) => [s.id, costOfUnits(s.details.quantity ?? 0, s.details.unitPrice)]));
  const planned = new Map(toCreate.map((a) => [a.id, costOfUnits(a.quantity ?? 0, a.unitPrice)]));
  const costOf: CostOf = (id) => (saved.has(id) ? saved : planned).get(id) ?? null;
  plan.reconciliation = reconcile({ activity: report, normalized, positions: positions ?? undefined, gains: { ...printed, trace, costOf } });
  if (!normalized.unknown.length) {
    const failed = plan.reconciliation.groups.filter((g) => !passed(g)).map((g) => g.id);
    const misplaced = otherListing(plan.reconciliation, known);
    // Only when the reports agree with each other can a difference come from what is in Wealthfolio.
    const result = [...stored.filter((s) => !toReplace.includes(s)).map(asSaved), ...toCreate.map(asPlanned)];
    const wrong = failed.length || blockers.length ? [] : differences(report, result);
    const edited = wrong.length ? editedIn(stored, balanceEdits) : [];
    if (failed.length)
      blockers.push(["Balances or units do not reconcile with the reports",
        ...(misplaced.length ? [`An earlier import took ${misplaced.join(", ")} for the listing in the other country. ${importAgain(misplaced.join(", "))}`]
          : failed.includes("opening-cash") ? ["An account already holds cash when this report starts. Export a report that starts earlier"]
          : failed.includes("account-units") ? [`An account sold or sent out units that this report does not show arriving. If it had them before ${from}, export a report that starts earlier. If NDEX entered their arrival after ${wanted.to}, export one that ends later`]
          // The activity report agrees with itself, but not with the position report.
          : failed.every((id) => id.startsWith("household-")) ? [`If NDEX entered a booking after ${wanted.to} under an earlier date, the activity and position reports for that day cannot agree. Then export both again, up to a later day`] : []),
      ].join(". "));
    if (wrong.length)
      blockers.push(`Wealthfolio would not match NDEX after this import: ${list(wrong)}. ${
        edited.length ? `You edited activities in Wealthfolio, which can cause this: ${list(edited)}` : "Export all of these reports again, up to a later day"}`);
  }
  return plan;
}

interface Gains { report: GainsReport; sha256: string }
/** What an import's gains reports say on the last day of its activity report. Of two for the same days, the one that NDEX printed last counts. */
function printedCosts(gains: Gains[], end: string | null) {
  const newest = [...gains].sort((a, b) => (b.report.header.createdOn ?? "").localeCompare(a.report.header.createdOn ?? ""));
  const realized = newest.flatMap(({ report, sha256 }) => (report.kind === "realized-gains" ? [{ ...report.header, sales: report.sales.map((x) => ({ ...x, sha256 })) }] : []));
  const lists = newest.flatMap(({ report, sha256 }) => (report.kind === "unrealized-gains" ? [{ ...report.header, holdings: report.holdings.map((x) => ({ ...x, sha256 })) }] : []));
  // NDEX averages all it knows when it prints, so a report of other days can count more or less than the activities show.
  const sold = realized.filter((r) => r.periodEnd === end).sort((a, b) => (a.periodStart ?? "").localeCompare(b.periodStart ?? ""))[0];
  const held = lists.find((l) => l.periodEnd === end);
  return {
    sales: sold?.sales ?? [], holdings: held?.holdings ?? null, salesFrom: sold?.periodStart ?? null, isComplete: Boolean(sold && held),
    salesDate: (sold ?? realized[0])?.periodEnd ?? null, holdingsDate: (held ?? lists[0])?.periodEnd ?? null,
  };
}

const ONE_REPORT = "Export one report from NDEX that covers both periods and all accounts";
const list = (items: string[]): string => items.slice(0, 5).join("; ") + (items.length > 5 ? `; and ${items.length - 5} more` : "");
/** As Wealthfolio shows it, so that it can be found there. */
const inWords = (account: string, date: string, type: string, units?: string | null, symbol?: string | null, amount?: string | null): string =>
  `${account} ${date.slice(0, 10)} ${typeInWords(type)} ${symbol && units ? `${units} ${symbol}` : amount ?? ""}`.trim();
const nameOf = ({ details: d, metadata }: StoredActivity): string => inWords(metadata.ndexAccount, d.date, d.activityType, d.quantity, d.assetSymbol, d.amount);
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

/**
 * NDEX goes by the day it entered a booking, which it does not print. That is close to one of the two dates: a
 * trade made just before a month-end settles after it, so the report that shows it tells which. Null while none does.
 */
function basisOf(reports: (Coverage & { rows: Dates[] })[]): Basis | null {
  const some = (tells: (d: Dates, from: string, to: string) => boolean) => reports.some(({ from, to, rows }) => from && to && rows.some((d) => tells(d, from, to)));
  const byTrade = some((d, _, to) => d.traded <= to && d.settled > to);
  const bySettlement = some((d, from) => d.traded < from && d.settled >= from);
  return byTrade === bySettlement ? null : byTrade ? "traded" : "settled";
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
function compare(
  report: ActivityReport, normalized: NormalizationResult, stored: StoredActivity[], basis: Basis | null,
  isShown: (s: StoredActivity) => boolean, isLaterCost: (a: NormalizedActivity, s: StoredActivity) => boolean,
) {
  const signature = (rows: { id: string }[]) => rows.map((r) => r.id).sort().join(",");
  const wanted = new Map(normalized.activities.map((a) => [a.id, a]));
  /** How well a cost is known. NDEX's activity report shows it, its gains reports only imply it. */
  const certainty = (unitPrice: string | undefined, flags: string[] = []) => (unitPrice === undefined ? 0 : flags.includes("DERIVED_COST") ? 1 : 2);
  /** An edit of yours always stays. */
  const hasBetterCost = (a: NormalizedActivity, s: StoredActivity): boolean => {
    const { imported, flags } = s.metadata;
    const more = certainty(a.unitPrice, a.flags) - certainty(imported.unitPrice, flags);
    return edits(s).length === 0 && (more > 0 || (more === 0 && a.type === "TRANSFER_IN" && a.unitPrice !== imported.unitPrice && isLaterCost(a, s)));
  };
  /** A transfer's other side, or its book cost, can come only in a later report. A shorter one takes neither away. */
  const isKept = (a: NormalizedActivity | undefined, s: StoredActivity): boolean => {
    if (!a || signature(a.sources) !== signature(s.metadata.sources)) return false;
    const [hasOther, hadOther] = [a.flow, s.metadata.flow].map((flow) => flow === "internal");
    if (hasOther !== hadOther) return hadOther!;
    // Units that seemed to go straight to the listing in the other country can turn out to have passed through an account.
    if (a.transferGroup && !s.metadata.transferGroup) return false;
    // The units held before a split decide its ratio, and NDEX can add some of them later.
    return a.type === "SPLIT" ? a.amount === s.metadata.imported.amount : !hasBetterCost(a, s);
  };
  const [kept, toReplace, vanished]: [StoredActivity[], StoredActivity[], StoredActivity[]] = [[], [], []];
  for (const s of stored) {
    if (isKept(wanted.get(s.id), s)) kept.push(s);
    else if (isShown(s)) toReplace.push(s);
    else if (isDue(report, s, basis)) vanished.push(s);
  }
  const present = new Set(kept.map((s) => s.id));
  return { kept, toReplace, vanished, toCreate: normalized.activities.filter((a) => !present.has(a.id)) };
}

/** Whether this report would show it if NDEX still had it. It starts early enough, but both dates have to lie before its end as long as nothing tells which one counts. */
const isDue = ({ header: { periodEnd: to } }: ActivityReport, s: StoredActivity, basis: Basis | null): boolean =>
  to !== null && (basis ? [datesOf(s)[basis]] : Object.values(datesOf(s))).every((d) => d <= to);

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
      const [replaced, lost] = [plan.toReplace.map(rebuildRow), await cutOff(host)];
      const drafts = plan.toCreate.map((a) => {
        const row = toImportRow(a, accountIds.get(a.accountId)!, summary.id, plan.activity!.sha256);
        const comment = notesOn(replaced, a) || notesOn(lost, a);
        const exchangeMic = row.symbol ? plan.listings.get(securityKey(a.security!)) : undefined;
        return { ...row, ...(comment ? { comment } : {}), ...(exchangeMic ? { exchangeMic } : {}) };
      });

      progress("Looking up exchanges");
      const rows = await withExchanges(host, drafts);
      progress("Checking activities with Wealthfolio");
      const checked = rows.length ? await host.activities.checkImport(rows) : [];
      // A replaced activity still exists here, so it may be reported as a duplicate.
      const rejected = checked.filter((r) => r.errors && Object.keys(r.errors).length);
      if (rejected.length) throw new Error(`Wealthfolio rejected ${activityCount(rejected.length)}. ${describe(rejected)}`);

      await saveReplaced(host, summary.id, replaced);
      // From here on an interruption can be undone from this record.
      await saveBatch(host, record);
      writing = true;
      if (plan.toReplace.length) {
        progress("Replacing corrected activities");
        await removeActivities(host, plan.toReplace.map((s) => s.details.id));
      }
      if (checked.length) {
        progress(`Importing ${activityCount(checked.length)}`);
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
    const finished = summary.problems.length ? [] : (await finishedWith(host, covered(plan), plan.documents.flatMap((d) => d.sections).filter(isSnapshot))).filter((r) => r.summary.id !== summary.id);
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

/** What you wrote on the activities that this one replaces, or on a trade that NDEX cancelled and booked again as this one. */
function notesOn(replaced: ActivityImport[], a: NormalizedActivity): string {
  const about = (r: ActivityImport) => r.metadata as unknown as StoredMetadata;
  const sameRow = replaced.filter((r) => about(r).sources.some((x) => a.sources.some((y) => x.id === y.id)));
  const sameTrade = replaced.map((r) => ({ r, was: about(r) })).filter(({ was }) => a.category === "trade" && was.ndexAccount === a.accountId
    && was.imported.type === a.type && was.imported.date === a.date && was.security === securityKey(a.security!)).map(({ r }) => r);
  return (sameRow.length ? sameRow : sameTrade).flatMap((r) => r.comment ?? []).join("\n");
}
/** What unfinished imports took out. They may have been cut off before they put anything in its place. */
async function cutOff(host: ImportHost): Promise<ActivityImport[]> {
  const unfinished = await unfinishedBatches(host);
  return (await Promise.all((await listBatches(host)).filter((b) => unfinished.has(b.id)).map((b) => readReplaced(host, b)))).flat();
}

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
  progress(`Removing ${activityCount(mine.length)}`);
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
  if (remaining) throw new Error(`${activityCount(remaining)} could not be removed`);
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
  if (result.errors.length) throw new Error(`${activityCount(result.errors.length)} could not be removed`);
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
