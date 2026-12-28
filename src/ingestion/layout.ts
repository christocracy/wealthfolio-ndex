import { ReportFormatError, type PageText, type TextItem, type TextLine } from "./types";

const BASELINE_TOLERANCE = 0.6;
const EDGE_TOLERANCE = 5;

/** Groups items into lines by baseline, top of page first. */
export function toLines(page: PageText): TextLine[] {
  const sorted = [...page.items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: TextLine[] = [];
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - item.y) <= BASELINE_TOLERANCE) last.items.push(item);
    else lines.push({ y: item.y, items: [item] });
  }
  for (const line of lines) line.items.sort((a, b) => a.x - b.x);
  return lines;
}

export const lineText = (line: TextLine): string =>
  line.items.map((i) => i.text).join(" ").replace(/\s+/g, " ").trim();

export const right = (i: TextItem): number => i.x + i.width;

export const near = (a: number, b: number, tolerance = EDGE_TOLERANCE): boolean =>
  Math.abs(a - b) <= tolerance;

/** Finds a column-header word. The layout is only trusted when it is present. */
export function headerItem(lines: TextLine[], text: string, page: number, nth = 0): TextItem {
  const hits = lines.flatMap((l) => l.items).filter((i) => i.text.trim() === text);
  const hit = hits.sort((a, b) => a.x - b.x)[nth];
  if (!hit) throw new ReportFormatError(`Column heading "${text}" not found`, page);
  return hit;
}

const NUMBER = /^-?(\d{1,3}(,\d{3})*|\d+)(\.\d+)?$/;
const PERCENT = /^-?\d+(,\d{3})*(\.\d+)?%$/;

export const isNumber = (s: string): boolean => NUMBER.test(s.trim());
export const isPercent = (s: string): boolean => PERCENT.test(s.trim());

/** Strips thousands separators. Rejects anything that is not a plain number. */
export function parseNumber(s: string, page?: number): string {
  if (!isNumber(s)) throw new ReportFormatError(`Expected a number, found "${s}"`, page);
  return s.trim().replace(/,/g, "");
}

export function parsePercent(s: string, page?: number): string {
  if (!isPercent(s)) throw new ReportFormatError(`Expected a percentage, found "${s}"`, page);
  return s.trim().replace(/[,%]/g, "");
}

export function parseSlashDate(s: string, page?: number): string {
  const m = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(s.trim());
  if (!m) throw new ReportFormatError(`Expected a date, found "${s}"`, page);
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  assertRealDate(iso, page);
  return iso;
}

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

export function monthNumber(name: string): number | null {
  const i = MONTHS.indexOf(name.toLowerCase());
  return i < 0 ? null : i + 1;
}

/** "February 28, 2030" to 2030-02-28. */
export function parseLongDate(s: string, page?: number): string {
  const m = /^([A-Za-z]+) (\d{1,2}), (\d{4})$/.exec(s.trim());
  const month = m && monthNumber(m[1]!);
  if (!m || !month) throw new ReportFormatError(`Expected a date, found "${s}"`, page);
  const iso = `${m[3]}-${String(month).padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
  assertRealDate(iso, page);
  return iso;
}

function assertRealDate(iso: string, page?: number): void {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso)
    throw new ReportFormatError(`"${iso}" is not a calendar date`, page);
}
