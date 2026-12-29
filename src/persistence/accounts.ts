import type { Account } from "@wealthfolio/addon-sdk";
import Decimal from "decimal.js";
import type { ActivityAccountSection } from "../ingestion/types";
import type { BatchRecord } from "./batches";
import type { ImportHost } from "./host";
import type { StoredActivity } from "./mapping";

/** Plan type as NDEX labels it. "Sp RRSP" is a spousal RRSP. */
export function registrationOf(label: string): string {
  const plan = /^(FHSA|RESP|Sp RRSP|RRSP|TFSA|Cash)\b/.exec(label)?.[1];
  return plan === "Sp RRSP" ? "Spousal RRSP" : plan === "Cash" || !plan ? "Non-registered" : plan;
}

/**
 * NDEX can print only the last three characters of its account numbers. What it puts in front of them is not known,
 * so a report also counts as shortened when none of its accounts was imported before, but one of them ends like one that was.
 */
export function areShortened(ids: string[], known: string[]): boolean {
  return ids.some((id) => /[^A-Z\d]|^X*.{0,3}$/i.test(id))
    || (!ids.some((id) => known.includes(id)) && ids.some((id) => known.some((k) => k.endsWith(id.slice(-3)))));
}

export interface AccountPlan {
  ndexId: string;
  currency: string;
  registration: string;
  /** Null when the account will be created. */
  existing: Account | null;
  name: string;
  problem: string | null;
}

/**
 * The Wealthfolio account each NDEX account was imported into, whatever its number is now, and
 * the NDEX accounts whose activities can no longer be read. `accounts` includes archived ones.
 */
export function importedAccounts(records: BatchRecord[], accounts: Account[], stored: StoredActivity[]): { idOf: Map<string, string>; gone: string[] } {
  const idOf = new Map(records.flatMap((r) => Object.entries(r.accounts)));
  // Reinstalling the add-on loses its records. Then the number or the activities themselves tell.
  for (const { details, metadata: { ndexAccount } } of stored)
    if (!idOf.has(ndexAccount)) idOf.set(ndexAccount, accounts.find((a) => !a.isArchived && a.accountNumber === ndexAccount)?.id ?? details.accountId);
  const found = new Map(accounts.map((a) => [a.id, a]));
  const isGone = (record: BatchRecord, ndexId: string) => {
    const account = found.get(idOf.get(ndexId)!);
    // An unfinished import makes a deleted account again when it is finished.
    return account ? Boolean(account.isArchived) : record.summary.status === "complete";
  };
  return { idOf, gone: [...new Set(records.flatMap((r) => r.active.filter((id) => isGone(r, id))))] };
}

/**
 * One Wealthfolio account per NDEX account. NDEX keeps a separate cash ledger
 * for each currency, so this keeps every balance directly comparable.
 * `accounts` includes archived ones, so that none is made a second time.
 */
export function planAccounts(sections: ActivityAccountSection[], accounts: Account[], idOf: Map<string, string>): AccountPlan[] {
  const taken = new Set(idOf.values());
  return sections.map((s) => {
    const numbered = accounts.filter((a) => a.accountNumber === s.accountId && !taken.has(a.id));
    const match = accounts.find((a) => a.id === idOf.get(s.accountId)) ?? numbered.find((a) => !a.isArchived) ?? numbered[0] ?? null;
    let problem: string | null = null;
    if (match?.isArchived && (s.rows.length || !new Decimal(s.openingCash).isZero()))
      problem = "An archived Wealthfolio account has this number. If this add-on filled it, restore it in Wealthfolio's settings and hide it instead. Otherwise give it another number";
    else if (match && match.currency !== s.currency)
      problem = `The Wealthfolio account is in ${match.currency}, but NDEX reports ${s.currency}`;
    else if (match && match.trackingMode === "HOLDINGS")
      problem = "The Wealthfolio account tracks holdings only and cannot take transactions";
    return {
      ndexId: s.accountId, currency: s.currency, registration: registrationOf(s.label), existing: match,
      name: match?.name ?? `${registrationOf(s.label)} ${s.currency} ${s.accountId}`, problem,
    };
  });
}

/**
 * Canada uses average cost, and Wealthfolio's default is FIFO. It averages within
 * one account only, so this is not a full adjusted cost base across accounts.
 */
const AVERAGE_COST_META = JSON.stringify({
  accounting: { costBasisMethod: "WAC", costBasisProfile: "GENERIC", poolingScope: "ACCOUNT" },
});

export function usesAverageCost(account: Account): boolean {
  try {
    return JSON.parse(account.meta ?? "{}").accounting?.costBasisMethod === "WAC";
  } catch {
    return false;
  }
}

/** Returns NDEX account id -> Wealthfolio account id. */
export async function ensureAccounts(host: ImportHost, plans: AccountPlan[]): Promise<Map<string, string>> {
  const blocked = plans.find((p) => p.problem);
  if (blocked) throw new Error(`${blocked.name}: ${blocked.problem}`);
  const ids = new Map<string, string>();
  for (const plan of plans) {
    const account = plan.existing ?? await host.accounts.create({
      name: plan.name, accountType: "SECURITIES", group: plan.registration, currency: plan.currency,
      accountNumber: plan.ndexId, isDefault: false, isActive: true, isArchived: false,
      trackingMode: "TRANSACTIONS", meta: AVERAGE_COST_META,
    });
    ids.set(plan.ndexId, account.id);
  }
  return ids;
}
