import {
  headerItem, isNumber, lineText, near, parseNumber, parseSlashDate, right, toLines,
} from "./layout";
import { readFrame } from "./header";
import {
  ReportFormatError, type ActivityAccountSection, type ActivityReport, type Diagnostic,
  type PageText, type RawActivityRow, type ReportHeader, type TextItem, type TextLine,
} from "./types";

export const ACTIVITY_TITLE = "Client Activity Report";
/** NDEX can print only the last three characters of its account numbers. */
export const SHORTENED = 'This report shows only the end of each account number. Untick "Display confidential client/account Ids" on NDEX\'s report page, then export all of these reports again';

const HEADING_LINES = new Set([
  "Symbol,", "Account Trade Settlement Activity Total", "CUSIP Description Quantity",
  "Id Date Date Type Amount", "or code",
]);
/** A wrapped description sits at most this far above or below its row. */
const MAX_WRAP_DISTANCE = 14;

interface Columns {
  symbol: number;
  description: number;
  code: number;
  quantityRight: number;
  amountRight: number;
}

interface PendingRow {
  y: number;
  row: RawActivityRow;
  parts: { y: number; text: string }[];
}

type OpenSection = Omit<ActivityAccountSection, "currency" | "openingDate" | "openingCash" | "closingDate" | "closingCash">
  & Partial<ActivityAccountSection>;

export function parseActivityReport(
  pages: PageText[],
): { report: ActivityReport; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const accounts: ActivityAccountSection[] = [];
  let header: ReportHeader | null = null;
  let declaredPageCount: number | null = null;
  let current: OpenSection | null = null;
  let sequence = 0;
  let before: Columns | null = null;

  for (const page of pages) {
    const p = page.pageNumber;
    const frame = readFrame(toLines(page), ACTIVITY_TITLE, p);
    header ??= frame.header;
    if (frame.footer) declaredPageCount ??= frame.footer.of;
    if (!frame.body.length) continue; // NDEX appends empty pages to its return summary, so perhaps here too.

    // NDEX sometimes leaves the headings out where an account runs on to the next page. Its columns stay in
    // the same place, and a figure that does not line up with them is still refused.
    const cols: Columns = before && current && !hasColumnHeading(frame.body) ? before : readColumns(frame.body, p);
    before = cols;
    const pending: PendingRow[] = [];
    const orphans: TextLine[] = [];
    let rowOnPage = 0;

    for (const line of frame.body) {
      const text = lineText(line);
      if (HEADING_LINES.has(text)) continue;

      const account = /^Account: (.+?) \(([^()]+)\)( \(CLOSED\))?$/.exec(text);
      if (account) {
        if (current) throw new ReportFormatError("A new account starts before the previous one closes", p);
        current = { accountId: account[2]!.trim(), label: account[1]!, closed: Boolean(account[3]), rows: [] };
        continue;
      }
      const currency = /^Amount Currency: ([A-Z]{3})$/.exec(text);
      if (currency && current) {
        current.currency = currency[1]!;
        continue;
      }
      const balance = /^(Opening|Closing) Cash Balance as of (\S+): (\S+)$/.exec(text);
      if (balance && current) {
        const date = parseSlashDate(balance[2]!, p);
        const cash = parseNumber(balance[3]!, p);
        if (balance[1] === "Opening") {
          current.openingDate = date;
          current.openingCash = cash;
        } else {
          current.closingDate = date;
          current.closingCash = cash;
          accounts.push(completeSection(current, p));
          current = null;
        }
        continue;
      }
      if (isRow(line)) {
        if (!current) throw new ReportFormatError("An activity appears outside any account", p);
        const parsed = parseRow(line, cols, p);
        if (parsed.row.accountId !== current.accountId)
          throw new ReportFormatError(parsed.row.accountId.slice(-3) === current.accountId.slice(-3)
            ? SHORTENED : `Row account ${parsed.row.accountId} is listed under ${current.accountId}`, p);
        parsed.row.rowOnPage = ++rowOnPage;
        parsed.row.sequence = ++sequence;
        current.rows.push(parsed.row);
        pending.push(parsed);
        continue;
      }
      if (line.items.every((i) => near(i.x, cols.description, 2))) {
        orphans.push(line);
        continue;
      }
      diagnostics.push({
        severity: "error", code: "UNPARSED_TEXT", page: p, raw: text,
        message: "Text on this page was not recognized",
      });
    }
    attachWrappedDescriptions(pending, orphans, p, diagnostics);
  }

  if (current) throw new ReportFormatError(`Account ${current.accountId} has no closing balance`);
  if (!header || accounts.length === 0) throw new ReportFormatError("The report contains no accounts");
  if (declaredPageCount !== null && declaredPageCount !== pages.length)
    diagnostics.push({
      severity: "error", code: "PAGE_COUNT_MISMATCH",
      message: `The report says it has ${declaredPageCount} pages, not ${pages.length}`,
    });
  return {
    report: { kind: "activity", header, accounts, pageCount: pages.length, declaredPageCount },
    diagnostics,
  };
}

const COLUMN_HEADINGS = new Set(["Symbol,", "Description", "Activity", "Quantity", "Total"]);
const hasColumnHeading = (body: TextLine[]): boolean => body.some((l) => l.items.some((i) => COLUMN_HEADINGS.has(i.text.trim())));

function readColumns(body: TextLine[], page: number): Columns {
  return {
    symbol: headerItem(body, "Symbol,", page).x,
    description: headerItem(body, "Description", page).x,
    code: headerItem(body, "Activity", page).x,
    quantityRight: right(headerItem(body, "Quantity", page)),
    amountRight: right(headerItem(body, "Total", page)),
  };
}

const DATE = /^\d{4}\/\d{2}\/\d{2}$/;
const isRow = (line: TextLine): boolean =>
  line.items.length >= 4 && DATE.test(line.items[1]!.text) && DATE.test(line.items[2]!.text);

function parseRow(line: TextLine, cols: Columns, page: number): PendingRow {
  const [account, trade, settle, ...rest] = line.items as [TextItem, TextItem, TextItem, ...TextItem[]];
  let symbol: string | null = null;
  let code: string | null = null;
  let quantity: string | null = null;
  let amount: string | null = null;
  const parts: PendingRow["parts"] = [];

  for (const item of rest) {
    const text = item.text.trim();
    if (amount === null && isNumber(text) && near(right(item), cols.amountRight, 2)) amount = parseNumber(text, page);
    else if (quantity === null && isNumber(text) && near(right(item), cols.quantityRight, 2)) quantity = parseNumber(text, page);
    else if (symbol === null && near(item.x, cols.symbol, 2)) {
      // A bond's CUSIP can be so wide that it runs into the description, and the two come as one text.
      const [first, ...more] = right(item) > cols.description ? text.split(" ") : [text];
      symbol = first!;
      if (more.length) parts.push({ y: line.y, text: more.join(" ") });
    }
    else if (code === null && near(item.x, cols.code, 4)) code = text;
    else if (item.x >= cols.description - 2 && item.x < cols.code - 4) parts.push({ y: line.y, text });
    else throw new ReportFormatError(`"${text}" does not line up with any column`, page);
  }
  if (code === null) throw new ReportFormatError("An activity has no type code", page);
  if (amount === null) throw new ReportFormatError("An activity has no amount", page);

  return {
    y: line.y,
    parts,
    row: {
      page, rowOnPage: 0, sequence: 0,
      accountId: account.text.trim(),
      tradeDate: parseSlashDate(trade.text, page),
      settlementDate: parseSlashDate(settle.text, page),
      symbol, code, quantity, amount,
      description: parts.map((x) => x.text).join(" "),
    },
  };
}

/**
 * Long descriptions wrap onto lines centred on their row, so a fragment can sit
 * above or below it. Each belongs to the nearest row; a tie is not guessed.
 */
function attachWrappedDescriptions(
  rows: PendingRow[], orphans: TextLine[], page: number, diagnostics: Diagnostic[],
): void {
  const touched = new Set<PendingRow>();
  for (const line of orphans) {
    const ranked = rows
      .map((row) => ({ row, distance: Math.abs(row.y - line.y) }))
      .sort((a, b) => a.distance - b.distance);
    const [best, second] = ranked;
    if (!best || best.distance > MAX_WRAP_DISTANCE || (second && second.distance - best.distance < 1)) {
      diagnostics.push({
        severity: "error", code: "UNATTACHED_DESCRIPTION", page, raw: lineText(line),
        message: "A description line could not be matched to one activity",
      });
      continue;
    }
    best.row.parts.push({ y: line.y, text: lineText(line) });
    touched.add(best.row);
  }
  for (const r of touched)
    r.row.description = r.parts.sort((a, b) => b.y - a.y).map((x) => x.text).join(" ");
}

function completeSection(s: OpenSection, page: number): ActivityAccountSection {
  if (!s.currency || !s.openingDate || s.openingCash === undefined || !s.closingDate || s.closingCash === undefined)
    throw new ReportFormatError(`Account ${s.accountId} is missing its currency or a balance`, page);
  return s as ActivityAccountSection;
}
