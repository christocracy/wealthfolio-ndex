/** Draws fictional reports with NDEX's page layout, so tests use the real PDF path. */
import { PDFDocument, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";

export type Row = [trade: string, settle: string, symbol: string, description: string, code: string, quantity: string, amount: string];
export interface AccountSpec {
  id: string; label: string; currency: "CAD" | "USD"; closed?: boolean;
  opening: string; closing: string; rows: Row[];
}
export interface ActivitySpec { start: string; end: string; openingDate: string; closingDate: string; accounts: AccountSpec[]; household?: string }

const SIZE = 9;
class Sheet {
  constructor(readonly page: PDFPage, readonly font: PDFFont) {}
  left(x: number, y: number, text: string, size = SIZE) { if (text) this.page.drawText(text, { x, y, size, font: this.font }); }
  right(edge: number, y: number, text: string, size = SIZE) { this.left(edge - this.font.widthOfTextAtSize(text, size), y, text, size); }
}

let printed = 0;
/** Each one is printed a second after the one before it. */
async function document(): Promise<{ doc: PDFDocument; add: () => Sheet }> {
  const doc = await PDFDocument.create();
  doc.setCreationDate(new Date(Date.UTC(2030, 2, 1, 0, 0, printed++)));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  return { doc, add: () => new Sheet(doc.addPage([792, 612]), font) };
}

const HOUSEHOLD = "9ZZ-100";
function titles(s: Sheet, title: string, period: string, extra: string, household = HOUSEHOLD): void {
  s.left(249.6, 566, title);
  s.left(249.6, 552, `FOR: JANE SAMPLE (#${household})`);
  s.left(249.6, 538, period);
  s.left(560, 538, extra);
  s.left(542.4, 514, "Created on March 1, 2030");
}

export async function activityPdf(spec: ActivitySpec): Promise<Uint8Array> {
  const { doc, add } = await document();
  const sheets: Sheet[] = [];
  let sheet!: Sheet;
  let y = 0;
  const newPage = () => {
    sheet = add();
    sheets.push(sheet);
    titles(sheet, "Client Activity Report", `From ${spec.start} to ${spec.end}`, "All activity types", spec.household);
    sheet.left(249.6, 527, "(Process Date)");
    sheet.left(181.1, 479.5, "Symbol,");
    sheet.left(33.8, 474.5, "Account"); sheet.left(91.9, 474.5, "Trade"); sheet.left(132.1, 474.5, "Settlement");
    sheet.left(583.9, 474.5, "Activity"); sheet.right(758.1, 474.5, "Total");
    sheet.left(181.1, 470, "CUSIP"); sheet.left(226.5, 470, "Description"); sheet.right(662.9, 470, "Quantity");
    sheet.left(33.8, 465, "Id"); sheet.left(94.1, 465, "Date"); sheet.left(143.9, 465, "Date");
    sheet.left(583.9, 465, "Type"); sheet.right(758.1, 465, "Amount");
    sheet.left(181.1, 460.5, "or code");
    y = 440;
  };
  const need = (height: number) => { if (!sheet || y - height < 50) newPage(); };
  const line = (text: string) => { need(14); sheet.left(33.8, y, text); y -= 14; };

  for (const a of spec.accounts) {
    need(60);
    line(`Account: ${a.label} (${a.id})${a.closed ? " (CLOSED)" : ""}`);
    line(`Amount Currency: ${a.currency}`);
    line(`Opening Cash Balance as of ${spec.openingDate}: ${a.opening}`);
    for (const [trade, settle, symbol, description, code, quantity, amount] of a.rows) {
      const wrapped = description.split("\n");
      need(9 * wrapped.length + 5);
      const middle = y - (9 * (wrapped.length - 1)) / 2;
      sheet.left(33.8, middle, a.id, 8); sheet.left(82.8, middle, trade, 8); sheet.left(132.5, middle, settle, 8);
      sheet.left(181.1, middle, symbol, 8);
      wrapped.forEach((text, i) => sheet.left(226.5, y - 9 * i, text, 8));
      sheet.left(586.1, middle, code, 8);
      if (quantity) sheet.right(662.9, middle, quantity, 8);
      sheet.right(758.1, middle, amount, 8);
      y -= 9 * (wrapped.length - 1) + 14;
    }
    line(`Closing Cash Balance as of ${spec.closingDate}: ${a.closing}`);
  }
  sheets.forEach((s, i) => s.right(761, 25, `${i + 1}/${sheets.length}`));
  return doc.save();
}

export type MonthSpec = [label: string, begin: string, inflows: string, outflows: string, net: string, end: string, change: string, ror: string, bench: string];
export async function performancePdf(
  months: MonthSpec[], summary?: { ytd: string; begin: string; end: string }, year = 2030,
): Promise<Uint8Array> {
  const { doc, add } = await document();
  if (summary) {
    const s = add();
    titles(s, "ROR (Time Weighted) Performance", `As at February 28, ${year}`, "Currency: CAD");
    s.left(33.8, 471, "Period"); s.left(380.2, 471, "YTD");
    s.left(33.8, 457.5, "Beginning date"); s.left(380.2, 457.5, `${year - 1}/12/31`);
    s.left(33.8, 443.5, "Beginning Market Value (incl. Accrued Interest)"); s.left(380.2, 443.5, summary.begin);
    s.left(33.8, 429, `Ending Market Value as of ${year}/02/28 (incl. Accrued Interest)`); s.left(380.2, 429, summary.end);
    s.left(33.8, 407, "Rate of Return"); s.left(380.2, 407, summary.ytd);
    s.left(40.5, 374.5, "- The service fees are considered as outflows for the calculation of the returns.");
    s.right(761, 25, "1/1");
  }
  const s = add();
  titles(s, "Household Monthly Rate of Return Report (default)", `From December 31, ${year - 1} to February 28, ${year}`, "Currency: CAD");
  s.right(193.9, 472.5, "Beginning Market"); s.right(378.3, 472.5, "Net Inflows/"); s.right(465.7, 472.5, "Ending Market");
  s.right(564.6, 472.5, "Change in Market"); s.right(628, 472.5, "Rate of");
  s.left(34.5, 468, "Period"); s.right(242, 468, "Inflows"); s.right(290.6, 468, "Outflows");
  s.right(680.7, 467, "CASH IDX"); s.left(680.7, 470, "1", 6); s.right(718, 467, "SPX"); s.left(718, 470, "2", 6);
  s.right(196.1, 463, "Value"); s.right(380.5, 463, "Outflows"); s.right(467.8, 463, "Value"); s.right(566.8, 463, "Value"); s.right(630.2, 463, "Return");
  months.forEach((m, i) => {
    const y = 451.5 - 14 * i;
    s.left(34.5, y, m[0], 8);
    [196.1, 242, 290.5, 380.5, 467.8, 566.8, 630.2, 721.8].forEach((edge, c) => s.right(edge, y, m[c + 1]!, 8));
  });
  s.left(37.9, 115, "1", 6); s.left(41.4, 112, "Sample Cash Rate"); s.left(37.9, 104.5, "2", 6); s.left(41.4, 101.5, "Sample Equity Index");
  s.left(37.9, 82, "- No rate of return is annualized.");
  s.right(761, 25, "1/1");
  return doc.save();
}

export interface PositionLine {
  kind: "class" | "position" | "cash" | "total";
  weight?: string; description: string; symbol?: string; quantity?: string; costCurrency?: string; cost?: string;
  book: string; priceCurrency?: string; price?: string; market: string; gain: string; yieldPct?: string; income?: string;
}
export async function positionPdf(asAt: string, usdRate: string, lines: PositionLine[]): Promise<Uint8Array> {
  const { doc, add } = await document();
  const s = add();
  titles(s, "Household Classified Position Report (Position)", `As at ${asAt}`, "Currency: CAD");
  s.right(762, 473.5, `Exchange rate: 1.00 USD = ${usdRate} CAD`);
  s.right(696, 463.5, "Curr."); s.right(757.5, 463.5, "Income on");
  s.left(42.3, 458.5, "% of"); s.left(230.5, 458.5, "Symbol,"); s.right(384.8, 458.5, "Average"); s.right(454.5, 458.5, "Book");
  s.right(505.6, 458.5, "Close"); s.right(575.3, 458.5, "Market"); s.right(636.7, 458.5, "Unreal.");
  s.left(74.6, 454, "Position"); s.right(322.8, 454, "Quantity"); s.right(695.9, 454, "Yield At"); s.right(757.5, 454, "Current");
  s.left(41.3, 449, "Total"); s.left(230.5, 449, "CUSIP"); s.right(384.9, 449, "Cost"); s.right(454.5, 449, "Value");
  s.right(505.5, 449, "Price"); s.right(575.2, 449, "Value"); s.right(636.7, 449, "G/L ($)");
  s.right(696, 444.5, "Last Clos."); s.right(757.5, 444.5, "Positions");
  lines.forEach((l, i) => {
    const y = 432.5 - 14 * i;
    if (l.kind === "total") s.left(34.5, y, l.description, 8);
    else { s.left(41.7, y, l.weight ?? "1.0%", 8); s.left(73.1, y, l.description, 8); }
    if (l.symbol) s.left(229, y, l.symbol, 8);
    if (l.quantity) s.right(324.3, y, l.quantity, 8);
    if (l.costCurrency) s.left(340.6, y, l.costCurrency, 7);
    if (l.cost) s.right(386.3, y, l.cost, 8);
    s.right(455, y, l.book, 8);
    if (l.priceCurrency) s.left(467, y, l.priceCurrency, 7);
    if (l.price) s.right(507, y, l.price, 8);
    s.right(576, y, l.market, 8); s.right(637.5, y, l.gain, 8);
    if (l.yieldPct) s.right(696.5, y, l.yieldPct, 8);
    if (l.income) s.right(758.5, y, l.income, 8);
  });
  s.right(761, 25, "1/1");
  return doc.save();
}
