import Decimal from "decimal.js";
import {
  headerItem, isNumber, isPercent, lineText, near, parseNumber, parseSlashDate, right, toLines,
} from "./layout";
import { readFrame } from "./header";
import {
  ReportFormatError, type Diagnostic, type Holding, type PageText, type RealizedGainsReport, type RealizedSale,
  type ReportHeader, type TextItem, type TextLine, type UnrealizedGainsReport,
} from "./types";

export const REALIZED_TITLE = "Household Realized Gain and Loss Report";
export const UNREALIZED_TITLE = "Household Unrealized Gain and Loss Report";

export function parseRealizedGains(pages: PageText[]): { report: RealizedGainsReport; diagnostics: Diagnostic[] } {
  const { header, rows: sales } = readAccounts<RealizedSale>(pages, {
    title: REALIZED_TITLE, begins: /^\d{4}\/\d{2}\/\d{2}$/, words: 2,
    columns: (heading) => ({
      quantity: heading("Quantity"), averageCost: heading("Cost"), price: heading("Price"), priceGain: heading("G/L"), currencyGain: heading("G/L", 1),
      proceeds: heading("Disposition", 1), bookValue: heading("Value"), commission: heading("Disposition", 2), gain: heading("($)"), gainPct: heading("(%)"),
    }),
    added: ["bookValue", "gain"],
    // A long type runs into the name, and the two come as one text.
    row: ([date, ...rest], page) => ({ settlementDate: parseSlashDate(date!, page), description: rest.join(" ").replace(/^\S+ ?/, "") }),
  });
  return { report: { kind: "realized-gains", header, sales }, diagnostics: [] };
}

export function parseUnrealizedGains(pages: PageText[]): { report: UnrealizedGainsReport; diagnostics: Diagnostic[] } {
  const { header, rows: holdings } = readAccounts<Holding>(pages, {
    title: UNREALIZED_TITLE, begins: WEIGHT, words: 3,
    columns: (heading) => ({
      quantity: heading("Quantity"), averageCost: heading("Cost"), bookValue: heading("Value"), marketValue: heading("Value", 1),
      gain: heading("Gain/Loss ($)"), gainPct: heading("Gain/Loss (%)"),
    }),
    added: ["bookValue", "marketValue"],
    row: ([, ...words]) => ({ symbol: words.pop()!, description: words.join(" ") }),
  });
  return { report: { kind: "unrealized-gains", header, holdings }, diagnostics: [] };
}

const ACCOUNT = /^Account: .+? \(([^()]+)\)(?: \(CLOSED\))?$/;
/** One report prints a total on one line, the other its name and figures on three: "Total for", the figures, "Account". */
const TOTAL = /^(?:-?\d+\.\d % )?(?:Total for)? ?(Account|Household)?$/;
const WEIGHT = /^-?\d+\.\d %$/;
/** NDEX rounds each row before it adds them up. */
const CENT = "0.01";

type Figures = Record<string, { value: string; currency: string | null }>;
interface Layout<Row> {
  title: string;
  /** What the first text of every row looks like. */
  begins: RegExp;
  /** How many texts a row has at least, besides its figures. */
  words: number;
  /** Where the figures of each column end, which is where its heading ends. */
  columns: (heading: (text: string, nth?: number) => number) => Record<string, number>;
  /** The two amounts that the totals prove. */
  added: [string, string];
  /** What the words of a row say. */
  row: (words: string[], page: number) => Partial<Row>;
}

/**
 * Both reports list securities by account, and end each account with totals. A
 * report is only trusted when every row is recognized and adds up to them.
 */
function readAccounts<Row extends { accountId: string; description: string; page: number }>(
  pages: PageText[], layout: Layout<Row>,
): { header: ReportHeader; rows: Row[] } {
  const rows: Row[] = [];
  let header: ReportHeader | null = null;
  let account: { id: string; rows: Row[] } | null = null;
  let total: { of?: string; figures?: Figures } = {};
  let isComplete = false;

  for (const page of pages) {
    const p = page.pageNumber;
    const frame = readFrame(toLines(page), layout.title, p);
    header ??= frame.header;
    const { currency } = header;
    if (!currency) throw new ReportFormatError("The report does not state its currency", p);
    if (frame.footer && frame.footer.of !== pages.length)
      throw new ReportFormatError(`The report says it has ${frame.footer.of} pages, not ${pages.length}`);
    const first = frame.body.findIndex((l) => layout.begins.test(l.items[0]!.text.trim()) || /^(Account: |Total for)/.test(lineText(l)));
    if (first < 0) continue; // The totals show whether a line is missing.
    const headings = frame.body.slice(0, first);
    const columns = layout.columns((text, nth) => right(headerItem(headings, text, p, nth)));
    const nameAt = headerItem(headings, "Description", p).x;

    for (const line of frame.body.slice(first)) {
      const { words, figures } = readLine(line, columns);
      const [text, isFigures] = [words.join(" "), Object.keys(figures).length > 0];
      const opened = ACCOUNT.exec(text);
      const ends = TOTAL.exec(text);
      if (opened && !isFigures) {
        if (account) throw new ReportFormatError(`Account ${account.id} has no total`, p);
        account = { id: opened[1]!.trim(), rows: [] };
      } else if (!ends && layout.begins.test(words[0] ?? "")) {
        if (!account) throw new ReportFormatError("A security appears outside any account", p);
        const [quantity, one, other] = ["quantity", ...layout.added].map((c) => figures[c]);
        if (words.length < layout.words || !quantity || !one || !other || one.currency !== other.currency)
          throw new ReportFormatError(`"${text.slice(0, 40)}" is not complete`, p);
        const amounts = { quantity: quantity.value, [layout.added[0]]: one.value, [layout.added[1]]: other.value, currency: one.currency ?? currency };
        account.rows.push({ ...layout.row(words, p), ...amounts, accountId: account.id, page: p } as unknown as Row);
      } else if (ends) {
        total = { of: total.of ?? ends[1], figures: isFigures ? figures : total.figures };
        if (!total.of || !total.figures) continue;
        if (total.of === "Household") isComplete = true;
        else {
          if (!account) throw new ReportFormatError("A total appears outside any account", p);
          for (const column of layout.added) {
            const sum = account.rows.reduce((s, r) => s.plus((r as unknown as Record<string, string>)[column]!), new Decimal(0));
            if (!total.figures[column] || sum.minus(total.figures[column]!.value).abs().gt(new Decimal(CENT).times(account.rows.length)))
              throw new ReportFormatError(`The rows of account ${account.id} do not add up to its total`, p);
          }
          rows.push(...account.rows);
          account = null;
        }
        total = {};
      } else if (!isFigures && line.items.every((i) => near(i.x, nameAt, 2)) && account?.rows.length) {
        account.rows.at(-1)!.description += ` ${text}`;
      } else throw new ReportFormatError(`"${text.slice(0, 40)}" was not recognized`, p);
    }
  }
  if (!header || account || !isComplete) throw new ReportFormatError("The report ends before its last total");
  return { header, rows };
}

/** Tells the figures on a line, by the column each ends at, from its words. All words that matter stand in front of the units. */
function readLine(line: TextLine, columns: Record<string, number>): { words: string[]; figures: Figures } {
  const words: string[] = [];
  const figures: Figures = {};
  let currency: string | null = null;
  for (const item of line.items) {
    const text = item.text.trim();
    const value = text.replace(/ %$/, "%");
    const column = isNumber(value) || isPercent(value) ? Object.keys(columns).find((c) => near(right(item), columns[c]!, 2)) : undefined;
    if (column) {
      figures[column] = { value: isNumber(value) ? parseNumber(value) : value.slice(0, -1), currency };
      currency = null;
    } else if (isCurrency(item, columns)) currency = text;
    else if (item.x < columns.quantity! || !words.length) words.push(text);
  }
  return { words, figures };
}

/** NDEX prints a currency in front of an amount when it is not the report's own. Units have none, and a ticker comes before them. */
const isCurrency = (item: TextItem, columns: Record<string, number>): boolean => /^[A-Z]{3}$/.test(item.text.trim()) && item.x > columns.quantity!;
