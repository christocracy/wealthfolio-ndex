import Decimal from "decimal.js";
import type { ReportSection } from "../ingestion/types";

/** Groups thousands without converting to a float. */
export function figure(value: string): string {
  const [whole, fraction] = value.replace("-", "").split(".");
  const grouped = whole!.replace(/\B(?=(\d{3})+$)/g, ",");
  return `${value.startsWith("-") ? "−" : ""}${grouped}${fraction ? `.${fraction}` : ""}`;
}

/** Whole dollars, for figures NDEX itself rounds to the dollar. */
export const dollars = (value: string): string => figure(new Decimal(value).toFixed(0));

/** "+1,234" or "−1,234", so that a gap reads as a gap. */
export const signed = (text: string): string => (text.startsWith("−") || /^[0.]*$/.test(text) ? text : `+${text}`);

export const pct = (value: string | null): string => (value === null ? "–" : `${figure(value)}%`);

export const count = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-CA")} ${n === 1 ? one : many}`;

export const REPORT_NAMES: Record<ReportSection["kind"], string> = {
  activity: "Client activity",
  performance: "Monthly performance",
  "ror-summary": "Return summary",
  position: "Positions",
};

export function period(section: ReportSection): string {
  const { periodStart, periodEnd } = section.header;
  if (section.kind === "performance" && section.months.length)
    return `${section.months[0]!.period} to ${section.months[section.months.length - 1]!.period}`;
  if (section.kind === "ror-summary") return `to ${section.endingDate}`;
  if (section.kind === "position" || !periodStart) return periodEnd ?? "";
  return `${periodStart} to ${periodEnd}`;
}

const CATEGORY_ORDER = ["BUY", "SELL", "SPLIT", "DIVIDEND", "INTEREST", "FEE", "TAX", "CREDIT", "DEPOSIT", "WITHDRAWAL", "TRANSFER_IN", "TRANSFER_OUT", "ADJUSTMENT"];
export const byType = (a: string, b: string): number => CATEGORY_ORDER.indexOf(a) - CATEGORY_ORDER.indexOf(b);
export const typeName = (type: string): string => {
  const words = type.toLowerCase().replace("_", " ");
  return words[0]!.toUpperCase() + words.slice(1);
};

/** Inline, because Wealthfolio's stylesheet only carries the classes it uses itself. */
export const NUMBER = { textAlign: "right", fontVariantNumeric: "tabular-nums" } as const;
