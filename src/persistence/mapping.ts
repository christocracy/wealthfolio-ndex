import type { ActivityDetails, ActivityImport } from "@wealthfolio/addon-sdk";
import Decimal from "decimal.js";
import type { LedgerActivity } from "../reconciliation/ledger";
import { securityKey, type CostSource, type NormalizedActivity, type SecurityId, type WealthfolioType } from "../normalization/types";
import { canadianExchange } from "../normalization/securities";
import { ADDON_ID } from "./host";

/** Kept with every imported activity, so it can be traced to its PDF line. */
export interface StoredMetadata {
  v: 1;
  batchId: string;
  documentSha256: string;
  ndexAccount: string;
  category: string;
  flow: string;
  settlementDate: string;
  security?: string;
  transferGroup?: string;
  flags?: string[];
  costSource?: CostSource;
  /** The figures as imported, so a later edit can be told apart from them. */
  imported: Figures;
  sources: {
    id: string; page: number; row: number; code: string; symbol: string | null;
    description: string; quantity: string | null; amount: string;
  }[];
}

interface Figures {
  type: string;
  date: string;
  quantity?: string;
  unitPrice?: string;
  amount?: string;
  tax?: string;
}

export function toImportRow(
  a: NormalizedActivity, accountId: string, batchId: string, documentSha256: string,
): ActivityImport {
  const main = a.sources[0]!;
  const metadata: StoredMetadata = {
    v: 1, batchId, documentSha256, ndexAccount: a.accountId, category: a.category, flow: a.flow,
    settlementDate: main.settlementDate,
    ...(a.security ? { security: securityKey(a.security) } : {}),
    ...(a.transferGroup ? { transferGroup: a.transferGroup } : {}),
    ...(a.flags.length ? { flags: a.flags } : {}),
    ...(a.costSource ? { costSource: a.costSource } : {}),
    imported: { type: a.type, date: a.date, quantity: a.quantity, unitPrice: a.unitPrice, amount: a.amount, tax: a.tax },
    sources: a.sources.map((s) => ({
      id: s.id, page: s.page, row: s.rowOnPage, code: s.code, symbol: s.symbol,
      description: s.description, quantity: s.quantity, amount: s.amount,
    })),
  };
  return {
    // Wealthfolio requires the field on every row; empty means cash only.
    accountId, currency: a.currency, activityType: a.type, date: a.date, symbol: "",
    ...(a.subtype ? { subtype: a.subtype } : {}),
    // Wealthfolio drops the security from fees and taxes, so none is sent.
    ...(a.security && a.type !== "TAX" && a.type !== "FEE" ? listing(a.security, a.securityName) : {}),
    ...(a.quantity !== undefined ? { quantity: a.quantity } : {}),
    ...(a.unitPrice !== undefined ? { unitPrice: a.unitPrice } : {}),
    ...(a.amount !== undefined ? { amount: a.amount } : {}),
    ...(a.tax !== undefined
      ? { tax: a.tax, charges: [{ category: "tax" as const, label: "US withholding tax", amount: a.tax }] } : {}),
    // Wealthfolio expects a transfer that is not external to be linked. These are linked after the import.
    ...(a.type.startsWith("TRANSFER") ? { isExternal: !a.transferGroup } : {}),
    description: a.sources.map((s) => `${s.code}: ${s.description}`.trim()).join(" / ").slice(0, 500),
    sourceRecordId: a.id,
    metadata: metadata as unknown as Record<string, unknown>,
    isValid: true, isDraft: false,
  };
}

function listing(s: SecurityId, name?: string): Partial<ActivityImport> {
  const canadian = s.venue === "CA";
  return {
    symbol: s.symbol, instrumentType: "EQUITY",
    quoteCcy: canadian && !s.symbol.endsWith(".U") ? "CAD" : "USD",
    ...(name ? { symbolName: name } : {}),
    // US exchanges are left for Wealthfolio to look up.
    ...(canadian ? { exchangeMic: canadianExchange(s.symbol) } : {}),
  };
}

export interface StoredActivity {
  details: ActivityDetails;
  id: string;
  metadata: StoredMetadata;
}

const PREFIX = `addon:${ADDON_ID}:`;

/** Null for activities this add-on did not import. */
export function readStored(details: ActivityDetails): StoredActivity | null {
  const id = details.sourceRecordId;
  const addons = details.metadata?.addons as Record<string, unknown> | undefined;
  const metadata = addons?.[ADDON_ID] as StoredMetadata | undefined;
  return id?.startsWith(PREFIX) && metadata?.v === 1 ? { details, id: id.slice(PREFIX.length), metadata } : null;
}

/** The security NDEX reports for it. */
function reported({ metadata: { security: key } }: StoredActivity): SecurityId | null {
  return key ? { symbol: key.slice(0, key.lastIndexOf("@")), venue: key.slice(key.lastIndexOf("@") + 1) as SecurityId["venue"] } : null;
}
/** A ticker as far as every source writes it the same: "BRK" for both "BRK.B" and "BRK-B". */
const stem = (ticker: string): string => ticker.toUpperCase().replace(/[^A-Z0-9].*$/, "");
/** The ticker you gave it in Wealthfolio instead of NDEX's. Wealthfolio itself never renames one. */
const otherTicker = (s: StoredActivity): string | null =>
  s.details.assetSymbol && stem(s.details.assetSymbol) !== stem(reported(s)?.symbol ?? s.details.assetSymbol) ? s.details.assetSymbol : null;

/** The exchange of each security in Wealthfolio, where you may have picked another listing. New units have to go to the same one. */
export const listingsOf = (stored: StoredActivity[]): Map<string, string> => new Map(stored.flatMap((s) =>
  (s.metadata.security && s.details.exchangeMic && !otherTicker(s) ? [[s.metadata.security, s.details.exchangeMic] as const] : [])));

/** What Wealthfolio actually holds, in the shape the ledger replays. */
export function storedToLedger(s: StoredActivity): LedgerActivity {
  const { activityType, date, quantity, amount } = s.details;
  const [security, symbol] = [reported(s), otherTicker(s)];
  return toLedger(s, activityType, date.slice(0, 10), security && symbol ? { ...security, symbol } : security, quantity, amount);
}
/** The same activity as it was imported, whatever happened to it in Wealthfolio since. */
export const importedToLedger = (s: StoredActivity): LedgerActivity => {
  const { type, date, quantity, amount } = s.metadata.imported;
  return toLedger(s, type, date, reported(s), quantity, amount);
};
const toLedger = (
  s: StoredActivity, type: string, date: string, security: SecurityId | null, quantity: string | null | undefined, amount: string | null | undefined,
): LedgerActivity => ({
  accountId: s.metadata.ndexAccount, type: type as WealthfolioType, date,
  ...(security && type !== "TAX" && type !== "FEE" ? { security } : {}),
  ...(quantity != null ? { quantity } : {}),
  ...(amount != null ? { amount } : {}),
});

const FIGURES = { quantity: "units", amount: "amount", unitPrice: "price per unit", tax: "tax" } as const;
export const typeInWords = (type: string): string => type.toLowerCase().replaceAll("_", " ");

/**
 * What someone changed in this activity in Wealthfolio, in words. Its own isUserModified
 * flag cannot tell: linking the two legs of a transfer sets that flag as well.
 */
export function edits(s: StoredActivity, figures = Object.keys(FIGURES) as (keyof typeof FIGURES)[]): string[] {
  const { details: d, metadata: { imported } } = s;
  const changed: string[] = [];
  const say = (name: string, then = "empty", now: string | null = null) => changed.push(`${name} was ${then}, is now ${now ?? "empty"}`);
  if (d.activityType !== imported.type) say("type", typeInWords(imported.type), typeInWords(d.activityType));
  if (d.date.slice(0, 10) !== imported.date) say("date", imported.date, d.date.slice(0, 10));
  if (otherTicker(s)) say("security", reported(s)!.symbol, otherTicker(s));
  for (const figure of figures) {
    // Wealthfolio stores every figure without its sign, such as the units that a consolidation takes away.
    const [then, now] = [imported[figure], d[figure]].map((x) => new Decimal(x ?? 0).abs()) as [Decimal, Decimal];
    // It may also round a long unit price.
    if (now.minus(then).abs().gt(figure === "unitPrice" ? then.times("1e-6") : 0)) say(FIGURES[figure], imported[figure], d[figure]);
  }
  return changed;
}
/** Without edits that change neither cash nor units. */
export const balanceEdits = (s: StoredActivity): string[] => edits(s, ["quantity", "amount"]);
