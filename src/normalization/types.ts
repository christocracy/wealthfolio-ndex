import type { Diagnostic, GainsReport, RawActivityRow } from "../ingestion/types";

export type WealthfolioType =
  | "BUY" | "SELL" | "SPLIT" | "DEPOSIT" | "WITHDRAWAL" | "TRANSFER_IN" | "TRANSFER_OUT"
  | "DIVIDEND" | "INTEREST" | "CREDIT" | "FEE" | "TAX" | "ADJUSTMENT";

/** Whether money or units cross the household boundary. */
export type Flow = "external" | "internal" | "none";

export type Venue = "CA" | "US";

/** A ticker alone is ambiguous: CLF is a bond fund in Toronto and a steelmaker in New York. */
export interface SecurityId {
  symbol: string;
  venue: Venue;
}
export const securityKey = (s: SecurityId): string => `${s.symbol}@${s.venue}`;
/** A key as people write it, always with the market, because the same ticker can be held in both. */
export const securityLabel = (key: string): string => key.replace("@CA", " (Canada)").replace("@US", " (US)");

/** A source row with a fingerprint that is stable from one report to the next. */
export interface SourceRow extends RawActivityRow {
  id: string;
  currency: string;
}

export interface NormalizedActivity {
  /** Fingerprint of the first source row. Stable across reports. */
  id: string;
  /** Every source row this activity stands for. */
  sources: SourceRow[];
  accountId: string;
  currency: string;
  type: WealthfolioType;
  subtype?: string;
  date: string;
  security?: SecurityId;
  securityName?: string;
  quantity?: string;
  /** Derived as cash amount / quantity, so it includes any commission. For a transfer, what its units had cost. */
  unitPrice?: string;
  /** The figure that this cost was worked out from, when the activity report does not show it. */
  costSource?: CostSource;
  /** Final cash magnitude; for SPLIT, the ratio. */
  amount?: string;
  tax?: string;
  flow: Flow;
  category: string;
  /** Shared by the two legs of an internal transfer that Wealthfolio can link. */
  transferGroup?: string;
  flags: ActivityFlag[];
}

export type ActivityFlag = "MISSING_COST" | "DERIVED_COST" | "INFERRED_CODE" | "UNPAIRED_TRANSFER";

/** Where in which file. */
export interface CostSource { report: GainsReport["kind"]; sha256: string; page: number }

/** Rows with no economic effect once taken together: kept for audit, not imported. */
export interface MemoGroup {
  reason: string;
  sources: SourceRow[];
}

export interface NormalizationResult {
  activities: NormalizedActivity[];
  memos: MemoGroup[];
  /** Codes with no definition. Never guessed, never dropped. */
  unknown: SourceRow[];
  /** Tickers with a book cost correction that belongs to no transfer from outside. */
  corrected: ReadonlySet<string>;
  diagnostics: Diagnostic[];
}
