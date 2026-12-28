/**
 * What each NDEX activity code means. Every entry states the evidence, because
 * NDEX publishes no code list. See docs/transaction-codes.md.
 */
export type CodeRule =
  | "buy" | "sell" | "cancel-trade" | "distribution" | "us-dividend-gross" | "us-withholding"
  | "reinvested-distribution" | "interest" | "interest-reversal" | "fx"
  | "management-fee" | "custody-fee" | "service-fee" | "sales-tax"
  | "deposit" | "withdrawal" | "contribution" | "contribution-out" | "plan-withdrawal"
  | "transfer" | "split" | "cost-reset" | "grant" | "fee-refund" | "rounding" | "memo";

export interface CodeDefinition {
  rule: CodeRule;
  label: string;
  /** "confirmed": the data proves it. "inferred": it fits, but NDEX should confirm. */
  confidence: "confirmed" | "inferred";
}

export const NDEX_CODES: Record<string, CodeDefinition> = {
  BUY: { rule: "buy", label: "Purchase", confidence: "confirmed" },
  SELL: { rule: "sell", label: "Sale", confidence: "confirmed" },
  CXLBUY: { rule: "cancel-trade", label: "Cancelled purchase", confidence: "confirmed" },
  CXLSELL: { rule: "cancel-trade", label: "Cancelled sale", confidence: "inferred" },
  TXPDDV: { rule: "distribution", label: "Canadian distribution", confidence: "confirmed" },
  DIV: { rule: "distribution", label: "Dividend, no tax withheld", confidence: "confirmed" },
  DIVFI: { rule: "us-dividend-gross", label: "US dividend before withholding tax", confidence: "confirmed" },
  DIVWT: { rule: "us-withholding", label: "US withholding tax", confidence: "confirmed" },
  STKDIV: { rule: "reinvested-distribution", label: "Reinvested (non-cash) distribution", confidence: "confirmed" },
  INT: { rule: "interest", label: "Interest", confidence: "confirmed" },
  CXLINT: { rule: "interest-reversal", label: "Interest reversal", confidence: "inferred" },
  FX: { rule: "fx", label: "Currency conversion", confidence: "confirmed" },
  E70: { rule: "management-fee", label: "Management fee", confidence: "confirmed" },
  GS4: { rule: "sales-tax", label: "GST on management fee", confidence: "confirmed" },
  QS4: { rule: "sales-tax", label: "QST on management fee", confidence: "confirmed" },
  A46: { rule: "custody-fee", label: "Custody fee", confidence: "confirmed" },
  GS1: { rule: "sales-tax", label: "GST on custody or service fee", confidence: "confirmed" },
  QS1: { rule: "sales-tax", label: "QST on custody or service fee", confidence: "confirmed" },
  A41: { rule: "service-fee", label: "Registered account withdrawal fee", confidence: "confirmed" },
  C51: { rule: "fee-refund", label: "Management fee refund", confidence: "confirmed" },
  ETIN: { rule: "deposit", label: "Electronic deposit", confidence: "confirmed" },
  EFT: { rule: "withdrawal", label: "Electronic withdrawal", confidence: "confirmed" },
  CONT: { rule: "contribution", label: "Registered plan contribution", confidence: "confirmed" },
  "TO-FHS": { rule: "contribution-out", label: "Contribution sent to an FHSA", confidence: "confirmed" },
  "TO-TFS": { rule: "contribution-out", label: "Contribution sent to a TFSA", confidence: "confirmed" },
  "TO-RSP": { rule: "contribution-out", label: "Contribution sent to an RRSP", confidence: "confirmed" },
  DEREG: { rule: "plan-withdrawal", label: "Registered plan withdrawal", confidence: "confirmed" },
  HBP: { rule: "plan-withdrawal", label: "Home Buyers' Plan withdrawal", confidence: "confirmed" },
  "TFR-IN": { rule: "transfer", label: "Transfer in", confidence: "confirmed" },
  TFROUT: { rule: "transfer", label: "Transfer out", confidence: "confirmed" },
  SPLIT: { rule: "split", label: "Stock split", confidence: "confirmed" },
  COST: { rule: "cost-reset", label: "Book cost correction", confidence: "confirmed" },
  CESG: { rule: "grant", label: "Canada Education Savings Grant", confidence: "confirmed" },
  QESI: { rule: "grant", label: "Quebec Education Savings Incentive", confidence: "confirmed" },
  C01: { rule: "rounding", label: "Small cash adjustment", confidence: "inferred" },
  N09: { rule: "rounding", label: "Balance write-off", confidence: "confirmed" },
  TICLB: { rule: "memo", label: "RESP history: Canada Learning Bond", confidence: "inferred" },
  TIHIST: { rule: "memo", label: "RESP history: transfer in", confidence: "inferred" },
  TIHIST2: { rule: "memo", label: "RESP history: beneficiary transfer in", confidence: "inferred" },
  QIHIST: { rule: "memo", label: "RESP history: QESI transfer in", confidence: "inferred" },
  QCFILE: { rule: "memo", label: "RESP: QESI filing", confidence: "inferred" },
};
