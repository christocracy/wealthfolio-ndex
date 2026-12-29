import type { ActivityImport } from "@wealthfolio/addon-sdk";
import type { PerformanceReport, PositionReport, ReportSection, RorSummary } from "../ingestion/types";
import type { ImportHost } from "./host";

/** An import that is cut off stays "running", and an undo that is cut off stays "undoing". */
export type BatchStatus = "running" | "complete" | "failed" | "undoing" | "undone";

export interface BatchSummary {
  id: string;
  createdAt: string;
  status: BatchStatus;
  periodStart: string | null;
  periodEnd: string | null;
  imported: number;
  alreadyPresent: number;
  replaced: number;
  problems: string[];
}

/** Everything needed to audit, finish or undo one import. Written before the import changes anything. */
export interface BatchRecord {
  summary: BatchSummary;
  documents: { kind: string; sha256: string; createdOn: string | null }[];
  /** The Wealthfolio account of each NDEX account in its activity report. */
  accounts: Record<string, string>;
  /** Those of them with activities in it. */
  active: string[];
  /** Where in the PDF the rows are that were deliberately not imported, with the reason. */
  memos: { reason: string; rows: { id: string; page: number; row: number }[] }[];
  /** Where it saves NDEX's own figures, when NDEX printed them, and what each key held before. */
  snapshots: { key: string; createdOn: string | null; previous: string | null }[];
  /** Earlier imports that were unfinished until this one, as they were. Undoing it opens them again. */
  finished: BatchSummary[];
}

interface Store { storage: Pick<ImportHost["storage"], "get" | "set"> }
const INDEX = "batches";
const json = async <T>(host: Store, key: string, fallback: T): Promise<T> => {
  const raw = await host.storage.get(key);
  return raw === null ? fallback : (JSON.parse(raw) as T);
};

export const listBatches = (host: Store) => json<BatchSummary[]>(host, INDEX, []);
export const readBatch = (host: Store, id: string) => json<BatchRecord | null>(host, `batch.${id}`, null);
/** Oldest first. */
async function readBatches(host: Store, wanted: (b: BatchSummary) => boolean): Promise<BatchRecord[]> {
  return (await Promise.all((await listBatches(host)).filter(wanted).map(async (summary) => {
    const record = await readBatch(host, summary.id);
    // A cut inside the last save leaves the two different. The history decides.
    return record ? [{ ...record, summary }] : [];
  }))).flat();
}
/** Imports that were finished and not undone. */
export const completeRecords = (host: Store) => readBatches(host, (b) => b.status === "complete");
/** Every import that was not undone. */
export const keptRecords = (host: Store) => readBatches(host, (b) => b.status !== "undone");

export async function saveBatch(host: Store, record: BatchRecord): Promise<void> {
  // The record goes first: an index entry must never point at nothing.
  await host.storage.set(`batch.${record.summary.id}`, JSON.stringify(record));
  // Ids start with the time, so this keeps the oldest first, also when an older record changes.
  const others = (await listBatches(host)).filter((b) => b.id !== record.summary.id);
  await host.storage.set(INDEX, JSON.stringify([...others, record.summary].sort((a, b) => a.id.localeCompare(b.id))));
}

/** Wealthfolio refuses a stored value above about 250 KB. A part this size stays well below that. */
const PART = 50;
const partKey = (id: string, n: number) => `batch.${id}.replaced.${n}`;

/** Earlier activities an import replaces, ready to be put back. */
export async function saveReplaced(host: Store, id: string, rows: ActivityImport[]): Promise<void> {
  for (let i = 0; i < rows.length; i += PART) await host.storage.set(partKey(id, i / PART), JSON.stringify(rows.slice(i, i + PART)));
}

export async function readReplaced(host: Store, { id, replaced }: BatchSummary): Promise<ActivityImport[]> {
  const rows: ActivityImport[] = [];
  for (let n = 0; n * PART < replaced; n++) rows.push(...await json<ActivityImport[]>(host, partKey(id, n), []));
  if (rows.length !== replaced) throw new Error("The activities this import replaced could not be read");
  return rows;
}

/** Imports that failed, or were cut off while being made or undone, for example because Wealthfolio locked or was closed. */
const isUnfinished = (b: BatchSummary) => b.status !== "complete" && b.status !== "undone";
export const unfinishedBatches = async (host: Store) => new Set((await listBatches(host)).filter(isUnfinished).map((b) => b.id));

/** Shown with every figure until such an import is finished or undone. */
export const INCOMPLETE = "An import is not finished, so these figures may be incomplete. Finish or undo it on the NDEX Importer page";

/** Archiving an account in Wealthfolio hides it and its activities from add-ons, just as deleting it does. */
export const goneAccounts = (ids: string[]): string => `NDEX account${ids.length > 1 ? "s" : ""} ${[...ids].sort().join(", ")} ${ids.length > 1 ? "are" : "is"}`
  + " archived or deleted in Wealthfolio, so part of your history is missing. Restore an archived account in Wealthfolio's settings"
  + " and hide it instead, which keeps its history. If you deleted it, undo your imports, then import the reports again";

/** The activities a report shows. An import without an activity report has no start. */
export interface Coverage { accounts: string[]; from: string | null; to: string | null }
/** The same, with the file they came from. */
export interface PrintedCoverage extends Coverage { sha256?: string; createdOn?: string | null }
export const coverageOf = ({ accounts, summary, documents }: BatchRecord): PrintedCoverage => {
  const print = documents.find((d) => d.kind === "activity");
  return { accounts: Object.keys(accounts), from: summary.periodStart, to: summary.periodEnd, sha256: print?.sha256, createdOn: print?.createdOn };
};
export const covers = (by: Coverage, of: Coverage): boolean => !of.from
  || (by.from !== null && of.accounts.every((a) => by.accounts.includes(a)) && by.from <= of.from && by.to! >= of.to!);
/** Whether the first shows all that the second does, as NDEX sees it now: it is the same file, or knows more. */
export const replaces = (by: PrintedCoverage, of: PrintedCoverage): boolean => covers(by, of)
  && (!of.from || by.sha256 === of.sha256 || knowsMore(by, of) === true);

/** NDEX shows what it had entered by the last day of an activity report, or by the day it printed the report if that came first. */
export const enteredUntil = ({ to, createdOn }: Pick<PrintedCoverage, "to" | "createdOn">): string => [to!, createdOn?.slice(0, 10) ?? to!].sort()[0]!;
/** Whether the first can show corrections that the second lacks. Up to the same day, the one printed last does. Null when that is unclear. */
export function knowsMore(first: PrintedCoverage, second: PrintedCoverage): boolean | null {
  const [a, b] = [enteredUntil(first), enteredUntil(second)];
  return a === b ? isNewer(first.createdOn, second.createdOn) : a > b;
}

/** Whether the first was printed after the second. Null when that is unclear: a day alone says nothing about another report of that day. */
export function isNewer(first: string | null | undefined, second: string | null | undefined): boolean | null {
  if (!first || !second) return null;
  const length = first.length === second.length ? first.length : "2030-01-31".length;
  const [a, b] = [first.slice(0, length), second.slice(0, length)];
  return a === b ? null : a > b;
}

/** The unfinished imports that lack nothing once an import with this coverage and these other reports is verified. */
export async function finishedWith(host: Store, by: PrintedCoverage, dropped: SnapshotReport[]): Promise<BatchRecord[]> {
  const complete = await completeRecords(host);
  const finished: BatchRecord[] = [];
  for (const record of await readBatches(host, isUnfinished)) {
    // A later import can have brought all its activities already, but not its other reports.
    const later = complete.filter((r) => r.summary.id > record.summary.id).map(coverageOf);
    if (![by, ...later].some((c) => replaces(c, coverageOf(record)))) continue;
    const saved = await Promise.all(record.snapshots.map(async ({ key, createdOn, previous }) => {
      const text = await host.storage.get(key);
      const copies = [...dropped.filter((r) => keyOf(r) === key), ...(text && text !== previous ? [JSON.parse(text) as SnapshotReport] : [])];
      // An older copy does not stand in for the one that this import was to save.
      return copies.some((r) => isNewer(createdOn, r.header.createdOn) !== true);
    }));
    if (saved.every(Boolean)) finished.push(record);
  }
  return finished;
}

export type SnapshotReport = PerformanceReport | RorSummary | PositionReport;
export const isSnapshot = (s: ReportSection): s is SnapshotReport => s.kind === "performance" || s.kind === "ror-summary" || s.kind === "position";

/** What is stored now where these reports go, so that an undo can put it back. */
export const currentSnapshots = (host: Store, reports: SnapshotReport[]): Promise<BatchRecord["snapshots"]> =>
  Promise.all(reports.map(async (r) => ({ key: keyOf(r), createdOn: r.header.createdOn, previous: await host.storage.get(keyOf(r)) })));

/** NDEX's own figures are stored as reported, apart from anything calculated here. */
export async function saveSnapshots(host: Store, reports: SnapshotReport[]): Promise<void> {
  for (const report of reports) await host.storage.set(keyOf(report), JSON.stringify(withoutNames(report)));
}

/** The reports not saved yet, those that are older than what is saved, and any that contradict another copy of themselves. */
export async function unsavedSnapshots(
  host: Store, reports: SnapshotReport[],
): Promise<Record<"unsaved" | "older" | "conflicts", SnapshotReport[]>> {
  const byKey = new Map<string, SnapshotReport>();
  const found = { unsaved: [] as SnapshotReport[], older: [] as SnapshotReport[], conflicts: [] as SnapshotReport[] };
  for (const report of reports) {
    const first = byKey.get(keyOf(report));
    // NDEX attaches the same summary page to more than one report.
    if (!first) byKey.set(keyOf(report), report);
    else if (figures(first) !== figures(report)) found.conflicts.push(report);
    else if (isNewer(report.header.createdOn, first.header.createdOn)) byKey.set(keyOf(report), report);
  }
  for (const [key, report] of byKey) {
    const saved = await json<SnapshotReport | null>(host, key, null);
    if (!saved) found.unsaved.push(report);
    // NDEX can correct figures afterwards. Those it printed last count, and they are not final before the last day.
    else if (figures(saved) !== figures(report) || lastDayIn(saved) < lastDayIn(report)) found[isNewer(saved.header.createdOn, report.header.createdOn) ? "older" : "unsaved"].push(report);
  }
  return found;
}

/** Return reports up to one day can start in different months, and a shorter one must not take the place of a longer one. */
const keyOf = (r: SnapshotReport): string => `report.${r.kind}.${r.header.periodEnd}${r.kind === "performance" ? `.${r.months[0]?.period}` : ""}`;
/** The last day whose bookings it can show. */
export const lastDayIn = ({ header }: SnapshotReport): string => enteredUntil({ to: header.periodEnd, createdOn: header.createdOn });
/** The household name and number are not needed again, so they are not copied. */
const withoutNames = (r: SnapshotReport) => ({ ...r, page: undefined, header: { ...r.header, householdName: null, householdId: null } });
/** Copies of the same figures can be printed at different times, and start on another page of their file. */
const figures = (r: SnapshotReport): string => JSON.stringify(withoutNames(r), (key, value) => (key === "page" || key === "createdOn" ? undefined : value));
