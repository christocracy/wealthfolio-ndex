import type { Diagnostic } from "../ingestion/types";
import Decimal from "decimal.js";
import type { SecurityId, SourceRow, Venue } from "./types";

/** Removes the transaction wording NDEX appends to a security's name. */
export function securityName(description: string): string {
  return description
    .replace(/ - .*$/, "")
    .replace(/ (FOR INCOME|FED TAX WITHHELD|CONVERT TO CAD).*$/, "")
    .trim();
}

/**
 * ETFs that trade on Cboe Canada, not Toronto. NDEX prints no exchange, and
 * price providers have nothing for these under a Toronto listing.
 */
const CBOE_CANADA = new Set(["FLUR", "HISA", "VGAB"]);

/** Exchange code (MIC) of a Canadian listing. */
export const canadianExchange = (symbol: string): string => (CBOE_CANADA.has(symbol) ? "NEOE" : "XTSE");

export type VenueLookup = (row: SourceRow) => Venue;
export type KnownVenues = Record<string, Venue>;

/** Venue is decided per ticker and ledger currency, the narrowest split the data supports. */
export const venueKey = (symbol: string, ledgerCurrency: string): string => `${symbol}|${ledgerCurrency}`;

/** A security keeps the listing of its stored activities. Undoing the imports would take out much more than those. */
export const importAgain = (symbols: string): string =>
  `Delete all activities of ${symbols} in Wealthfolio, then import one activity report that covers them, together with the position report`;

const US_CODES = new Set(["DIVFI", "DIVWT"]);
const CONVERTED = /CONV(ERT)? TO CAD/;

/**
 * Decides where each security is listed from how NDEX books it:
 * - ".U" is Toronto's suffix for units that trade in US dollars;
 * - a US-dollar account otherwise holds US listings;
 * - in a Canadian-dollar account, US withholding tax or a conversion to CAD
 *   marks a US listing, and a distribution or an unconverted trade a Canadian one;
 * - when nothing of that happened yet, the position report shows what is held.
 */
export function resolveVenues(
  rows: SourceRow[], known: KnownVenues = {}, listed?: SecurityId[],
): { venueOf: VenueLookup; diagnostics: Diagnostic[] } {
  const venues: KnownVenues = { ...known };
  const diagnostics: Diagnostic[] = [];
  const groups = new Map<string, SourceRow[]>();
  for (const row of rows) {
    if (!row.symbol) continue;
    const key = venueKey(row.symbol, row.currency);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  for (const [key, group] of groups) {
    const { symbol, currency } = group[0]!;
    if (symbol!.endsWith(".U")) { venues[key] = "CA"; continue; }
    if (currency === "USD") { venues[key] = "US"; continue; }

    const us = group.some((r) => US_CODES.has(r.code) || CONVERTED.test(r.description));
    const caIncome = group.some((r) => r.code === "TXPDDV" || r.code === "STKDIV");
    const caTrade = group.some((r) => (r.code === "BUY" || r.code === "SELL") && !CONVERTED.test(r.description));
    let found: Venue | null = null;
    if (us && caIncome) {
      diagnostics.push({
        severity: "error", code: "SECURITY_CONFLICT",
        message: `${symbol} looks like both a Canadian and a US listing in ${currency} accounts`,
      });
    } else if (us) found = "US";
    else if (caIncome || caTrade) found = "CA";

    const before = known[key];
    if (found && before && found !== before)
      diagnostics.push({
        severity: "error", code: "SECURITY_CONFLICT",
        message: `${symbol} was imported before as a ${before} listing but now looks like a ${found} one. ${importAgain(symbol!)}`,
      });
    if (before) continue;
    // US-dollar accounts hold no Canadian listing, so one in the position report is held here. A US one is, if units are left here.
    const held = listed?.filter((s) => s.symbol === symbol).map((s) => s.venue) ?? [];
    const isLeft = !group.reduce((units, r) => units.plus(r.quantity ?? 0), new Decimal(0)).isZero();
    const shown = found ?? (held.includes("CA") ? "CA" : held.includes("US") && isLeft ? "US" : null);
    venues[key] = shown ?? "CA";
    if (!shown)
      diagnostics.push({
        severity: "warning", code: "SECURITY_ASSUMED",
        message: `Nothing shows yet where ${symbol} in ${currency} accounts is listed. It is assumed to be Canadian`
          + (listed ? "" : ". The position report for the same day can tell, if you drop it in as well"),
      });
  }
  return { venueOf: (row) => venues[venueKey(row.symbol!, row.currency)]!, diagnostics };
}
