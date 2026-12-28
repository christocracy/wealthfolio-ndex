import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import Decimal from "decimal.js";
import type { ActivityReport } from "../ingestion/types";
import type { SourceRow } from "./types";

const canonical = (n: string | null): string => (n === null ? "" : new Decimal(n).toFixed());

/**
 * Gives each row an id from its own values, plus a counter that separates
 * identical rows. The page number is left out because it changes from one
 * report to the next. The description of a security row is left out too: NDEX
 * reprints old rows under a security's current name.
 */
export function fingerprintRows(report: ActivityReport): SourceRow[] {
  const seen = new Map<string, number>();
  return report.accounts.flatMap((account) =>
    account.rows.map((row) => {
      const base = [
        "ndex-v1", row.accountId, row.tradeDate, row.settlementDate, row.code,
        row.symbol ?? "", canonical(row.quantity), canonical(row.amount),
        row.symbol ? "" : row.description.replace(/\s+/g, " ").trim(),
      ].join("\u001f");
      const occurrence = (seen.get(base) ?? 0) + 1;
      seen.set(base, occurrence);
      const id = bytesToHex(sha256(utf8ToBytes(`${base}\u001f${occurrence}`))).slice(0, 32);
      return { ...row, currency: account.currency, id };
    }),
  );
}
