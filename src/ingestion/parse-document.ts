import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { ACTIVITY_TITLE, parseActivityReport } from "./activity-report";
import { PERFORMANCE_TITLE, ROR_TITLE, parsePerformanceReport, parseRorSummary } from "./performance-report";
import { POSITION_TITLE, parsePositionReport } from "./position-report";
import { lineText, toLines } from "./layout";
import { readPdfText } from "./pdf-text";
import { ReportFormatError, type Diagnostic, type PageText, type ParsedDocument, type ReportSection } from "./types";

type Parser = (pages: PageText[]) => { report: ReportSection | null; diagnostics: Diagnostic[] };

const PARSERS: { title: string; parse: Parser }[] = [
  { title: ACTIVITY_TITLE, parse: parseActivityReport },
  { title: PERFORMANCE_TITLE, parse: parsePerformanceReport },
  { title: POSITION_TITLE, parse: parsePositionReport },
  { title: ROR_TITLE, parse: parseRorSummary },
];

/** The title is the first line of every NDEX page; the file name is not used. */
export function detectReport(page: PageText): string | null {
  const first = toLines(page)[0];
  const text = first ? lineText(first) : "";
  return PARSERS.find((p) => text.startsWith(p.title))?.title ?? null;
}

/** One NDEX file can hold several reports back to back; each is parsed on its own. */
export function parsePages(pages: PageText[]): { sections: ReportSection[]; diagnostics: Diagnostic[] } {
  const groups: { title: string; pages: PageText[] }[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const page of pages) {
    const title = detectReport(page);
    if (!title) {
      diagnostics.push({
        severity: "error", code: "UNKNOWN_PAGE", page: page.pageNumber,
        message: page.items.length ? "This page is not a supported NDEX report" : "This page has no selectable text",
      });
      continue;
    }
    const last = groups[groups.length - 1];
    if (last?.title === title) last.pages.push(page);
    else groups.push({ title, pages: [page] });
  }
  if (groups.length === 0) throw new ReportFormatError("This file is not a supported NDEX report");
  const sections: ReportSection[] = [];
  for (const group of groups) {
    const result = PARSERS.find((p) => p.title === group.title)!.parse(group.pages);
    if (result.report) sections.push(result.report);
    diagnostics.push(...result.diagnostics);
  }
  return { sections, diagnostics };
}

export async function parseDocument(fileName: string, bytes: Uint8Array): Promise<ParsedDocument> {
  const hash = bytesToHex(sha256(bytes));
  const { pages, madeAt } = await readPdfText(bytes);
  const parsed = parsePages(pages);
  // The pages print only the day. The time tells which of two reports from one day is newer.
  for (const { header } of parsed.sections) if (header.createdOn && madeAt?.startsWith(header.createdOn)) header.createdOn = madeAt;
  return { fileName, sha256: hash, pageCount: pages.length, ...parsed };
}
