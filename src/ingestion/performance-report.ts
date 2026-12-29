import {
  headerItem, isPercent, lineText, monthNumber, near, parseNumber, parsePercent,
  parseSlashDate, right, toLines,
} from "./layout";
import { readFrame } from "./header";
import {
  ReportFormatError, type BenchmarkReturn, type Diagnostic, type MonthlyPerformanceRow,
  type PageText, type PerformanceReport, type ReportHeader, type RorSummary, type TextItem,
  type TextLine,
} from "./types";

export const PERFORMANCE_TITLE = "Household Monthly Rate of Return Report";
export const ROR_TITLE = "ROR (Time Weighted) Performance";

interface BenchmarkColumn { index: string; id: string; right: number }

export function parsePerformanceReport(
  pages: PageText[],
): { report: PerformanceReport; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const months: MonthlyPerformanceRow[] = [];
  const notes: string[] = [];
  const names = new Map<string, string>();
  let header: ReportHeader | null = null;
  let benchmarks: BenchmarkColumn[] = [];
  let declared: number | null = null;

  for (const page of pages) {
    const p = page.pageNumber;
    const frame = readFrame(toLines(page), PERFORMANCE_TITLE, p);
    header ??= frame.header;
    declared ??= frame.footer?.of ?? null;
    const firstRow = frame.body.findIndex((l) => periodOf(l) !== null);
    // The table grows every month, until the notes below it move to a page without any months. That can repeat the headings, which end with this word.
    const start = firstRow < 0 ? frame.body.findIndex((l) => l.items.some((i) => i.text.trim() === "Return")) + 1 : firstRow;
    const [headings, rows] = [frame.body.slice(0, start), frame.body.slice(start)];
    if (firstRow >= 0) benchmarks = readBenchmarkColumns(headings);

    const cols = firstRow < 0 ? null : {
      begin: right(headerItem(headings, "Value", p, 0)),
      inflows: right(headerItem(headings, "Inflows", p)),
      outflows: right(headerItem(headings, "Outflows", p, 0)),
      net: right(headerItem(headings, "Outflows", p, 1)),
      end: right(headerItem(headings, "Value", p, 1)),
      change: right(headerItem(headings, "Value", p, 2)),
      ror: right(headerItem(headings, "Return", p)),
    };

    let footnote: string | null = null;
    for (const line of rows) {
      const text = lineText(line);
      const period = periodOf(line);
      if (period && cols) {
        const cells = line.items.slice(1);
        const take = (edge: number, name: string): string => {
          const hit = cells.find((c) => near(right(c), edge, 2));
          if (!hit) throw new ReportFormatError(`${text.slice(0, 20)}: no ${name}`, p);
          cells.splice(cells.indexOf(hit), 1);
          return hit.text;
        };
        months.push({
          period, page: p,
          beginningValue: parseNumber(take(cols.begin, "beginning value"), p),
          inflows: parseNumber(take(cols.inflows, "inflows"), p),
          outflows: parseNumber(take(cols.outflows, "outflows"), p),
          netFlows: parseNumber(take(cols.net, "net flows"), p),
          endingValue: parseNumber(take(cols.end, "ending value"), p),
          change: parseNumber(take(cols.change, "change"), p),
          returnPct: parsePercent(take(cols.ror, "return"), p),
          benchmarks: benchmarks.map((b): BenchmarkReturn => {
            const hit = cells.find((c) => isPercent(c.text) && near(right(c), b.right));
            if (hit) cells.splice(cells.indexOf(hit), 1);
            return { id: b.id, name: null, returnPct: hit ? parsePercent(hit.text, p) : null };
          }),
        });
        if (cells.length) unparsed(diagnostics, p, cells.map((c) => c.text).join(" "));
        continue;
      }
      if (/^\d$/.test(text)) footnote = text;
      else if (footnote) {
        names.set(footnote, text);
        footnote = null;
      } else if (text.startsWith("- ")) notes.push(text.slice(2));
      else unparsed(diagnostics, p, text);
    }
  }

  if (!header || months.length === 0) throw new ReportFormatError("The report contains no months");
  if (declared !== null && declared !== pages.length)
    diagnostics.push({ severity: "error", code: "PAGE_COUNT_MISMATCH", message: `The report says it has ${declared} pages, not ${pages.length}` });
  for (const m of months)
    m.benchmarks.forEach((b, i) => { b.name = names.get(benchmarks[i]!.index) ?? null; });
  for (const b of benchmarks)
    if (months.every((m) => m.benchmarks.find((x) => x.id === b.id)?.returnPct == null))
      diagnostics.push({
        severity: "info", code: "BENCHMARK_BLANK",
        message: `The report lists benchmark ${b.id} but prints no returns for it`,
      });
  return { report: { kind: "performance", header, months, notes }, diagnostics };
}

function periodOf(line: TextLine): string | null {
  const m = /^([A-Za-z]+) (\d{4})$/.exec(line.items[0]?.text.trim() ?? "");
  const month = m && monthNumber(m[1]!);
  return m && month ? `${m[2]}-${String(month).padStart(2, "0")}` : null;
}

/** Benchmarks are headed by an id with a small footnote number to its right. */
function readBenchmarkColumns(headings: TextLine[]): BenchmarkColumn[] {
  const items = headings.flatMap((l) => l.items);
  const marks = items.filter((i) => /^\d$/.test(i.text.trim()));
  return marks.sort((a, b) => a.x - b.x).map((mark) => {
    const id = items.find((i: TextItem) => i !== mark && near(right(i), mark.x, 1.5) && Math.abs(i.y - mark.y) < 6);
    if (!id) throw new ReportFormatError(`Benchmark ${mark.text} has no identifier`);
    return { index: mark.text.trim(), id: id.text.trim(), right: right(mark) };
  });
}

export function parseRorSummary(
  pages: PageText[],
): { report: RorSummary | null; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  let report: RorSummary | null = null;
  for (const page of pages) {
    const p = page.pageNumber;
    const frame = readFrame(toLines(page), ROR_TITLE, p);
    if (frame.body.length === 0) continue; // NDEX appends blank continuation pages
    const cells = (prefix: string): TextItem[] => {
      const line = frame.body.find((l) => l.items[0]!.text.startsWith(prefix));
      if (!line) throw new ReportFormatError(`The rate of return summary has no "${prefix}" line`, p);
      return line.items.slice(1);
    };
    const labels = cells("Period");
    const dates = cells("Beginning date");
    const begin = cells("Beginning Market Value");
    const end = cells("Ending Market Value");
    const ror = cells("Rate of Return");
    if ([dates, begin, end, ror].some((c) => c.length !== labels.length))
      throw new ReportFormatError("The rate of return summary has uneven columns", p);
    const endingLabel = frame.body.find((l) => l.items[0]!.text.startsWith("Ending Market Value"))!.items[0]!.text;
    report = {
      kind: "ror-summary", header: frame.header, page: p,
      endingDate: parseSlashDate(/as of (\S+)/.exec(endingLabel)?.[1] ?? "", p),
      periods: labels.map((l, i) => ({
        label: l.text.trim(),
        beginningDate: parseSlashDate(dates[i]!.text, p),
        beginningValue: parseNumber(begin[i]!.text, p),
        endingValue: parseNumber(end[i]!.text, p),
        returnPct: parsePercent(ror[i]!.text, p),
      })),
      notes: frame.body.map(lineText).filter((t) => t.startsWith("- ")).map((t) => t.slice(2)),
    };
  }
  return { report, diagnostics };
}

function unparsed(diagnostics: Diagnostic[], page: number, raw: string): void {
  diagnostics.push({ severity: "error", code: "UNPARSED_TEXT", page, raw, message: "Text on this page was not recognized" });
}
