/** One positioned run of text. Coordinates are PDF points, origin bottom-left. */
export interface TextItem {
  x: number;
  y: number;
  width: number;
  text: string;
}

export interface PageText {
  pageNumber: number;
  items: TextItem[];
}

/** Items sharing a baseline, ordered left to right. */
export interface TextLine {
  y: number;
  items: TextItem[];
}

export type Severity = "error" | "warning" | "info";

export interface Diagnostic {
  severity: Severity;
  code: string;
  message: string;
  page?: number;
  accountId?: string;
  /** Source text, kept for local review. Never log this. */
  raw?: string;
}

export interface ReportHeader {
  title: string;
  householdName: string | null;
  householdId: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  /** When NDEX printed it, with the time when the file gives one for that day. */
  createdOn: string | null;
  currency: string | null;
}

export interface RawActivityRow {
  /** 1-based page of the source PDF. */
  page: number;
  /** 1-based position on that page, top to bottom. */
  rowOnPage: number;
  /** 1-based position in the whole report. */
  sequence: number;
  accountId: string;
  tradeDate: string;
  settlementDate: string;
  symbol: string | null;
  description: string;
  code: string;
  /** Signed quantity exactly as printed, thousands separators removed. */
  quantity: string | null;
  /** Signed cash effect exactly as printed, thousands separators removed. */
  amount: string;
}

export interface ActivityAccountSection {
  accountId: string;
  label: string;
  closed: boolean;
  currency: string;
  openingDate: string;
  openingCash: string;
  closingDate: string;
  closingCash: string;
  rows: RawActivityRow[];
}

export interface ActivityReport {
  kind: "activity";
  header: ReportHeader;
  accounts: ActivityAccountSection[];
  pageCount: number;
  /** Page count the report itself prints in its footer. */
  declaredPageCount: number | null;
}

export interface BenchmarkReturn {
  id: string;
  name: string | null;
  /** Percent as printed; null when the report leaves the column blank. */
  returnPct: string | null;
}

export interface MonthlyPerformanceRow {
  period: string; // YYYY-MM
  beginningValue: string;
  inflows: string;
  outflows: string;
  netFlows: string;
  endingValue: string;
  change: string;
  returnPct: string;
  benchmarks: BenchmarkReturn[];
  page: number;
}

export interface PerformanceReport {
  kind: "performance";
  header: ReportHeader;
  months: MonthlyPerformanceRow[];
  notes: string[];
}

export interface RorSummaryPeriod {
  label: string;
  beginningDate: string;
  beginningValue: string;
  endingValue: string;
  returnPct: string;
}

/** The "ROR (Time Weighted) Performance" page appended to other reports. */
export interface RorSummary {
  kind: "ror-summary";
  header: ReportHeader;
  endingDate: string;
  periods: RorSummaryPeriod[];
  notes: string[];
  page: number;
}

export interface PositionFigures {
  weightPct: string | null;
  bookValue: string;
  marketValue: string;
  unrealizedGain: string;
  yieldPct: string | null;
  income: string | null;
}

export interface PositionRow extends PositionFigures {
  classification: string;
  symbol: string;
  description: string;
  quantity: string;
  averageCost: string;
  averageCostCurrency: string;
  price: string;
  priceCurrency: string;
  page: number;
}

export interface PositionCashRow extends PositionFigures {
  classification: string;
  description: string;
  currency: string;
  page: number;
}

/** A subtotal, never a position: kept apart so it cannot be counted twice. */
export interface PositionSubtotal extends PositionFigures {
  classification: string;
  page: number;
}

export interface PositionReport {
  kind: "position";
  header: ReportHeader;
  exchangeRates: { from: string; to: string; rate: string }[];
  positions: PositionRow[];
  cash: PositionCashRow[];
  subtotals: PositionSubtotal[];
  total: PositionFigures;
}

/** One sale in NDEX's realized gains, which name the security but print no ticker. */
export interface RealizedSale {
  accountId: string;
  settlementDate: string;
  description: string;
  /** As printed, so negative. */
  quantity: string;
  /** What the units sold had cost. */
  bookValue: string;
  /** What the sale brought in after its commission, less that cost. */
  gain: string;
  /** Of these two amounts. */
  currency: string;
  page: number;
}

export interface RealizedGainsReport {
  kind: "realized-gains";
  header: ReportHeader;
  sales: RealizedSale[];
}

/** One security in one account. The position report shows only what all accounts hold together. */
export interface Holding {
  accountId: string;
  symbol: string;
  description: string;
  quantity: string;
  bookValue: string;
  marketValue: string;
  /** Of these two amounts. */
  currency: string;
  page: number;
}

export interface UnrealizedGainsReport {
  kind: "unrealized-gains";
  header: ReportHeader;
  holdings: Holding[];
}

export type GainsReport = RealizedGainsReport | UnrealizedGainsReport;
export type ReportSection = ActivityReport | PerformanceReport | RorSummary | PositionReport | GainsReport;

export interface ParsedDocument {
  fileName: string;
  sha256: string;
  pageCount: number;
  sections: ReportSection[];
  /** NDEX reports in the same file that nothing was taken from, by the title NDEX prints. */
  unused: { title: string; firstPage: number; lastPage: number }[];
  diagnostics: Diagnostic[];
}

export class ReportFormatError extends Error {
  constructor(message: string, readonly page?: number) {
    super(page ? `${message} (page ${page})` : message);
    this.name = "ReportFormatError";
  }
}
