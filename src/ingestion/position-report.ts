import Decimal from "decimal.js";
import {
  headerItem, isNumber, isPercent, lineText, near, parseNumber, parsePercent, right, toLines,
} from "./layout";
import { readFrame } from "./header";
import {
  ReportFormatError, type Diagnostic, type PageText, type PositionFigures, type PositionReport,
  type ReportHeader, type TextItem,
} from "./types";

export const POSITION_TITLE = "Household Classified Position Report (Position)";

const CASH_CURRENCY: Record<string, string> = {
  "Canadian Cash Balance": "CAD",
  "U.S. Cash Balance": "USD",
};
const CURRENCY = /^[A-Z]{3}$/;

export function parsePositionReport(
  pages: PageText[],
): { report: PositionReport; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const report: Omit<PositionReport, "header" | "total"> = {
    kind: "position", exchangeRates: [], positions: [], cash: [], subtotals: [],
  };
  let header: ReportHeader | null = null;
  let total: PositionFigures | null = null;
  let classification: string | null = null;

  for (const page of pages) {
    const p = page.pageNumber;
    const frame = readFrame(toLines(page), POSITION_TITLE, p);
    header ??= frame.header;
    const baseCurrency = header.currency;
    if (!baseCurrency) throw new ReportFormatError("The report does not state its currency", p);

    // Cash that is owed has a weight below zero.
    const isData = (t: string) => /^-?\d+\.\d% /.test(t) || t.startsWith("Totals ");
    const first = frame.body.findIndex((l) => isData(lineText(l)));
    if (first < 0) continue; // The total shows whether a line is missing.
    const headings = frame.body.slice(0, first);
    for (const line of headings) {
      const fx = /Exchange rate: 1\.00 ([A-Z]{3}) = ([\d.]+) ([A-Z]{3})/.exec(lineText(line));
      if (fx) report.exchangeRates.push({ from: fx[1]!, rate: fx[2]!, to: fx[3]! });
    }
    const cols = {
      symbol: headerItem(headings, "CUSIP", p).x,
      quantity: right(headerItem(headings, "Quantity", p)),
      cost: right(headerItem(headings, "Cost", p)),
      book: right(headerItem(headings, "Value", p, 0)),
      price: right(headerItem(headings, "Price", p)),
      market: right(headerItem(headings, "Value", p, 1)),
      gain: right(headerItem(headings, "G/L ($)", p)),
      yieldRight: right(headerItem(headings, "Last Clos.", p)),
      income: right(headerItem(headings, "Positions", p)),
    };

    for (const line of frame.body.slice(first)) {
      const text = lineText(line);
      if (!isData(text)) {
        diagnostics.push({ severity: "error", code: "UNPARSED_TEXT", page: p, raw: text, message: "Text on this page was not recognized" });
        continue;
      }
      const cells = [...line.items];
      const take = (match: (i: TextItem) => boolean): string | null => {
        const i = cells.findIndex(match);
        return i < 0 ? null : cells.splice(i, 1)[0]!.text.trim();
      };
      const numberAt = (edge: number) => take((i) => isNumber(i.text) && near(right(i), edge));
      const need = (v: string | null, name: string): string => {
        if (v === null) throw new ReportFormatError(`"${text.slice(0, 40)}" has no ${name}`, p);
        return parseNumber(v, p);
      };

      const isTotal = text.startsWith("Totals ");
      const weight = isTotal ? null : take((i) => i === line.items[0] && isPercent(i.text));
      const description = take((i) => i === line.items[isTotal ? 0 : 1])!;
      const yieldText = take((i) => isPercent(i.text) && near(right(i), cols.yieldRight));
      const income = numberAt(cols.income);
      const figures: PositionFigures = {
        weightPct: weight === null ? null : parsePercent(weight, p),
        bookValue: need(numberAt(cols.book), "book value"),
        marketValue: need(numberAt(cols.market), "market value"),
        unrealizedGain: need(numberAt(cols.gain), "unrealized gain"),
        yieldPct: yieldText === null ? null : parsePercent(yieldText, p),
        income: income === null ? null : parseNumber(income, p),
      };
      const symbol = isTotal ? null : take((i) => near(i.x, cols.symbol, 3));

      if (isTotal) total = figures;
      else if (symbol !== null) {
        if (!classification) throw new ReportFormatError(`${symbol} is not under a classification`, p);
        const costCurrency = take((i) => CURRENCY.test(i.text.trim()) && i.x < cols.cost);
        const priceCurrency = take((i) => CURRENCY.test(i.text.trim()) && i.x < cols.price);
        report.positions.push({
          classification, symbol, description, page: p, ...figures,
          quantity: need(numberAt(cols.quantity), "quantity"),
          averageCost: need(numberAt(cols.cost), "average cost"),
          averageCostCurrency: costCurrency ?? baseCurrency,
          price: need(numberAt(cols.price), "price"),
          // The report prints a currency only when it differs from its own.
          priceCurrency: priceCurrency ?? baseCurrency,
        });
      } else if (CASH_CURRENCY[description]) {
        report.cash.push({
          classification: classification ?? "", description,
          currency: CASH_CURRENCY[description]!, page: p, ...figures,
        });
      } else {
        classification = description;
        report.subtotals.push({ classification, page: p, ...figures });
      }
      if (cells.length)
        diagnostics.push({
          severity: "error", code: "UNPARSED_TEXT", page: p, raw: cells.map((c) => c.text).join(" "),
          message: `Unrecognized values on the "${description}" line`,
        });
    }
  }
  if (!header || !total) throw new ReportFormatError("The report has no total line");
  // NDEX rounds each line before it adds them up.
  const lines = [...report.positions, ...report.cash];
  const sum = lines.reduce((s, l) => s.plus(l.marketValue), new Decimal(0));
  if (sum.minus(total.marketValue).abs().gt(new Decimal("0.01").times(lines.length)))
    diagnostics.push({
      severity: "error", code: "TOTAL_MISMATCH",
      message: `The lines of the position report add up to ${sum.toFixed(2)}, but its total is ${total.marketValue}. A page may be missing, or in the file twice`,
    });
  return { report: { ...report, header, total }, diagnostics };
}
