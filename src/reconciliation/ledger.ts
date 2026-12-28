import Decimal from "decimal.js";
import { securityKey, type NormalizedActivity } from "../normalization/types";

/**
 * Replays activities under Wealthfolio's documented rules (activity-types.md).
 * It shares no code with the normalizer, so a wrong mapping shows up as a
 * balance that no longer reconciles.
 */
export interface LedgerState {
  cash: Map<string, Decimal>;
  /** accountId -> security key -> units */
  units: Map<string, Map<string, Decimal>>;
}

const CASH_SIGN: Record<string, 1 | -1 | 0> = {
  BUY: -1, SELL: 1, DEPOSIT: 1, WITHDRAWAL: -1, TRANSFER_IN: 1, TRANSFER_OUT: -1,
  DIVIDEND: 1, INTEREST: 1, CREDIT: 1, FEE: -1, TAX: -1, SPLIT: 0, ADJUSTMENT: 0,
};
const UNIT_SIGN: Record<string, 1 | -1> = { BUY: 1, SELL: -1, TRANSFER_IN: 1, TRANSFER_OUT: -1 };

export type LedgerActivity = Pick<NormalizedActivity,
  "accountId" | "type" | "date" | "security" | "quantity" | "amount">;

/** A split as NDEX prints it: the units it added. Its ratio gives the same only when everything held before it is there. */
export const asPrinted = (a: LedgerActivity): LedgerActivity => (a.type === "SPLIT" ? { ...a, type: "TRANSFER_IN" } : a);

export function replay(
  activities: LedgerActivity[],
  opening: { cash?: Map<string, Decimal>; units?: LedgerState["units"] } = {},
): LedgerState {
  const cash = new Map(opening.cash ?? []);
  const units: LedgerState["units"] = new Map(
    [...(opening.units ?? [])].map(([account, held]) => [account, new Map(held)]));

  // A split multiplies what was held when the day began, so it goes first.
  const ordered = [...activities].sort((a, b) =>
    a.date.localeCompare(b.date) || Number(b.type === "SPLIT") - Number(a.type === "SPLIT"));

  for (const a of ordered) {
    const inKind = Boolean(a.security) && a.type.startsWith("TRANSFER");
    if (!inKind && a.amount !== undefined) {
      const sign = CASH_SIGN[a.type];
      if (sign === undefined) throw new Error(`No cash rule for ${a.type}`);
      cash.set(a.accountId, (cash.get(a.accountId) ?? new Decimal(0)).plus(new Decimal(a.amount).times(sign)));
    }
    if (!a.security) continue;
    const held = units.get(a.accountId) ?? new Map<string, Decimal>();
    units.set(a.accountId, held);
    const key = securityKey(a.security);
    const before = held.get(key) ?? new Decimal(0);
    // 1 for 3 has no exact ratio. Wealthfolio ignores what differs after the 8th decimal.
    if (a.type === "SPLIT") held.set(key, before.times(a.amount!).toDecimalPlaces(8));
    else if (UNIT_SIGN[a.type]) held.set(key, before.plus(new Decimal(a.quantity!).times(UNIT_SIGN[a.type]!)));
  }
  return { cash, units };
}

/** Household units per security, leaving out positions that are fully closed. */
export function householdUnits(state: LedgerState): Map<string, Decimal> {
  const total = new Map<string, Decimal>();
  for (const held of state.units.values())
    for (const [key, units] of held) total.set(key, (total.get(key) ?? new Decimal(0)).plus(units));
  for (const [key, units] of total) if (units.isZero()) total.delete(key);
  return total;
}
