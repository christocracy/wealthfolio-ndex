import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { ACTIVITY_TITLE, parseActivityReport } from "./activity-report";
import { parseRealizedGains, parseUnrealizedGains, REALIZED_TITLE, UNREALIZED_TITLE } from "./gains-report";
import { readIdentity, type PageFrame } from "./header";
import { PERFORMANCE_TITLE, ROR_TITLE, parsePerformanceReport, parseRorSummary } from "./performance-report";
import { POSITION_TITLE, parsePositionReport } from "./position-report";
import { lineText, toLines } from "./layout";
import { readPdfText } from "./pdf-text";
import { ReportFormatError, type Diagnostic, type PageText, type ParsedDocument, type ReportSection } from "./types";

interface Reader {
  title: string;
  parse: (pages: PageText[]) => { report: ReportSection | null; diagnostics: Diagnostic[] };
  /** An import can do without this report, so one that cannot be read is left out instead of stopping the others. */
  optional?: true;
}

const READERS: Reader[] = [
  { title: ACTIVITY_TITLE, parse: parseActivityReport },
  { title: PERFORMANCE_TITLE, parse: parsePerformanceReport },
  { title: POSITION_TITLE, parse: parsePositionReport },
  { title: ROR_TITLE, parse: parseRorSummary },
  { title: REALIZED_TITLE, parse: parseRealizedGains, optional: true },
  { title: UNREALIZED_TITLE, parse: parseUnrealizedGains, optional: true },
];

/** NDEX prints some titles with the name of a layout behind them. */
const readerOf = (title: string): Reader | undefined => READERS.find((r) => title === r.title || title.startsWith(`${r.title} (`));

/** Consecutive pages of one report. */
interface Part { title: string; reader: Reader | undefined; period: string | null; footer: PageFrame["footer"]; hasTotal: boolean; pages: PageText[] }
/** What a report of what is held ends with. Not every one has page numbers. */
const LAST_TOTAL = /^(?:Totals |(?:-?\d+\.\d % )?Total for Household)/;

/**
 * A report ends where the title or the period changes, where the page numbers
 * start again, or after its last total. NDEX can put the same kind of report in
 * one file twice.
 */
function continues(last: Part, title: string | null, period: string | null, footer: PageFrame["footer"]): boolean {
  // A missing page leaves a gap in the numbers, and the reader of the report says so.
  const isNext = Boolean(last.footer && footer && footer.page > last.footer.page);
  // Some reports print their title on the first page only.
  if (title === null) return !last.reader && (isNext || !footer);
  return title === last.title && period === last.period && (isNext || (!last.footer && !footer && !last.hasTotal));
}

/** One NDEX file can hold any reports back to back. Each goes to its own reader, and one without a reader is named and left out. */
export function parsePages(pages: PageText[]): Pick<ParsedDocument, "sections" | "unused" | "diagnostics"> {
  const parts: Part[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const page of pages) {
    // The first line names the report. The file name is not used.
    const lines = toLines(page);
    const { title, period, footer } = readIdentity(lines);
    const hasTotal = lines.some((l) => LAST_TOTAL.test(lineText(l)));
    const last = parts.at(-1);
    if (last && continues(last, title, period, footer)) {
      last.pages.push(page);
      Object.assign(last, { footer, hasTotal });
    } else if (title !== null) parts.push({ title, reader: readerOf(title), period, footer, hasTotal, pages: [page] });
    // Such as a cover. A report that lacks this page shows it by its page numbers, its totals, or units that differ from the activity report's.
    else
      diagnostics.push({
        severity: "warning", code: "UNKNOWN_PAGE", page: page.pageNumber,
        message: `${page.items.length ? "This page is not from an NDEX report" : "This page has no selectable text"}, so it is left out`,
      });
  }
  if (parts.length === 0) throw new ReportFormatError("This file is not an NDEX report");
  const sections: ReportSection[] = [];
  const unused: ParsedDocument["unused"] = [];
  const leaveOut = (part: Part) => unused.push({ title: part.title, firstPage: part.pages[0]!.pageNumber, lastPage: part.pages.at(-1)!.pageNumber });
  for (const part of parts) {
    if (!part.reader) { leaveOut(part); continue; }
    try {
      const result = part.reader.parse(part.pages);
      if (result.report) sections.push(result.report);
      diagnostics.push(...result.diagnostics);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (!part.reader.optional) throw new ReportFormatError(`The ${part.reader.title} could not be read: ${reason}`);
      leaveOut(part);
      diagnostics.push({ severity: "warning", code: "UNREADABLE_REPORT", message: `The ${part.reader.title} is left out, because it could not be read: ${reason}` });
    }
  }
  return { sections, unused, diagnostics };
}

export async function parseDocument(fileName: string, bytes: Uint8Array): Promise<ParsedDocument> {
  const hash = bytesToHex(sha256(bytes));
  const { pages, madeAt } = await readPdfText(bytes);
  const parsed = parsePages(pages);
  // The pages print only the day. The time tells which of two reports from one day is newer.
  for (const { header } of parsed.sections) if (header.createdOn && madeAt?.startsWith(header.createdOn)) header.createdOn = madeAt;
  return { fileName, sha256: hash, pageCount: pages.length, ...parsed };
}
