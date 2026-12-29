import Decimal from "decimal.js";
import type { ActivityReport, Diagnostic } from "../ingestion/types";
import { NDEX_CODES } from "./codes";
import { fingerprintRows } from "./fingerprint";
import { resolveVenues, securityName, type KnownVenues } from "./securities";
import type {
  Flow, MemoGroup, NormalizationResult, NormalizedActivity, SecurityId, SourceRow, WealthfolioType,
} from "./types";

export interface NormalizeOptions {
  /** Listings settled by earlier imports. */
  knownVenues?: KnownVenues;
  /** What a position report for the last day of this report lists. */
  listed?: SecurityId[];
  /** The other side of each transfer that earlier imports paired, by row. They stay together. */
  paired?: ReadonlyMap<string, string>;
  /** Units of a security that an account held before a day, without those that this report shows. */
  heldBefore?: (accountId: string, symbol: string, day: string, shown: ReadonlySet<string>) => string;
}

const D = (s: string | null | undefined): Decimal => new Decimal(s ?? 0);
/** Enough to reproduce every cash amount. */
const PRICE_DECIMALS = 10;
/** Wealthfolio passes numbers on in a form that keeps 15 digits. More would come back changed, and fewer would not keep whole units whole. */
const RATIO_DIGITS = 15;

export function normalize(report: ActivityReport, options: NormalizeOptions = {}): NormalizationResult {
  const rows = fingerprintRows(report);
  const { venueOf, diagnostics } = resolveVenues(rows, options.knownVenues, options.listed);
  const activities: NormalizedActivity[] = [];
  const memos: MemoGroup[] = [];
  const unknown: SourceRow[] = [];
  const used = new Set<string>();
  const shown = new Set(rows.map((r) => r.id));
  const byRule = (rule: string) => rows.filter((r) => NDEX_CODES[r.code]?.rule === rule);
  const free = (r: SourceRow) => !used.has(r.id);
  const claim = (...claimed: SourceRow[]) => claimed.forEach((r) => used.add(r.id));

  const emit = (
    type: WealthfolioType, sources: SourceRow[], category: string, flow: Flow,
    extra: Partial<NormalizedActivity> = {},
  ): NormalizedActivity => {
    const main = sources[0]!;
    claim(...sources);
    const activity: NormalizedActivity = {
      id: main.id, sources, accountId: main.accountId, currency: main.currency, type,
      date: main.tradeDate, flow, category, flags: [], ...extra,
    };
    if (main.symbol) {
      activity.security = { symbol: main.symbol, venue: venueOf(main) };
      activity.securityName = securityName(main.description);
    }
    if (sources.some((s) => NDEX_CODES[s.code]?.confidence === "inferred")) activity.flags.push("INFERRED_CODE");
    activities.push(activity);
    return activity;
  };
  const cash = (r: SourceRow) => ({ amount: D(r.amount).abs().toFixed() });

  // ---- Rows that only make sense together. These run first. ----

  // A cancellation repeats its trade with the signs reversed.
  for (const cancel of byRule("cancel-trade")) {
    const original = cancel.code.slice("CXL".length);
    const trades = rows.filter((r) =>
      free(r) && r.code === original && r.accountId === cancel.accountId && r.symbol === cancel.symbol &&
      r.tradeDate === cancel.tradeDate && D(r.quantity).eq(D(cancel.quantity).neg()) &&
      D(r.amount).eq(D(cancel.amount).neg()));
    const trade = trades.find((r) => r.settlementDate === cancel.settlementDate) ?? trades[0];
    if (trade) {
      claim(cancel, trade);
      memos.push({ reason: "Trade and its cancellation", sources: [trade, cancel] });
    } else {
      claim(cancel);
      unknown.push(cancel);
      diagnostics.push(issue("error", "UNMATCHED_CANCELLATION", cancel,
        "This cancellation's original trade is not in the report. Export a period that includes both"));
    }
  }

  // Units and cash go out at the old cost and back in at the corrected cost.
  const correctedCosts: SourceRow[] = [];
  const costGroups = groupBy(byRule("cost-reset"), (r) => `${r.accountId}|${r.tradeDate}`);
  for (const group of costGroups.values()) {
    const net = group.reduce((s, r) => s.plus(D(r.amount)), new Decimal(0));
    const units = group.reduce((s, r) => s.plus(D(r.quantity)), new Decimal(0));
    claim(...group);
    if (net.isZero() && units.isZero()) {
      memos.push({ reason: "Book cost correction with no cash or unit effect", sources: group });
      correctedCosts.push(...group.filter((r) => r.symbol && D(r.quantity).isPositive()));
    } else {
      unknown.push(...group);
      diagnostics.push(issue("error", "UNBALANCED_COST_RESET", group[0]!,
        "This book cost correction changes cash or units, which has not been seen before"));
    }
  }

  // A reinvested distribution is credited, then debited on the same day: income
  // and book cost rise, cash and units do not.
  for (const debit of byRule("reinvested-distribution")) {
    const credit = rows.find((r) =>
      free(r) && NDEX_CODES[r.code]?.rule === "distribution" && r.accountId === debit.accountId &&
      r.symbol === debit.symbol && r.tradeDate === debit.tradeDate && D(r.amount).eq(D(debit.amount).neg()));
    if (credit && debit.quantity === null) {
      emit("ADJUSTMENT", [debit, credit], "reinvested-distribution", "none",
        { subtype: "NOTIONAL_DISTRIBUTION", ...cash(debit) });
    } else {
      claim(debit);
      unknown.push(debit);
      diagnostics.push(issue("error", "UNMATCHED_REINVESTMENT", debit,
        "No distribution of the same amount was paid that day"));
    }
  }

  // US dividends print the gross amount and the tax as two rows.
  for (const gross of byRule("us-dividend-gross")) {
    const tax = rows.find((r) =>
      free(r) && NDEX_CODES[r.code]?.rule === "us-withholding" && r.accountId === gross.accountId &&
      r.symbol === gross.symbol && r.tradeDate === gross.tradeDate &&
      isWithholding(D(gross.amount), D(r.amount)));
    if (tax)
      emit("DIVIDEND", [gross, tax], "dividend", "none",
        { amount: D(gross.amount).plus(D(tax.amount)).toFixed(), tax: D(tax.amount).neg().toFixed() });
    else emit("DIVIDEND", [gross], "dividend", "none", cash(gross));
  }
  for (const tax of byRule("us-withholding").filter(free)) {
    emit("TAX", [tax], "withholding-tax", "none", { subtype: "WITHHOLDING", ...cash(tax) });
    diagnostics.push(issue("warning", "UNMATCHED_WITHHOLDING", tax, "This withholding tax has no matching dividend"));
  }

  const mayPair = (a: SourceRow, b: SourceRow) => [[a, b] as const, [b, a] as const].every(([x, y]) => (options.paired?.get(x.id) ?? y.id) === y.id);
  const pair = (out: SourceRow, into: SourceRow, category: string) => {
    // Units can move to the same security's listing in the other country. Wealthfolio has two securities then, and links only equal ones.
    const isSame = !out.symbol || venueOf(out) === venueOf(into);
    const link = isSame ? { transferGroup: out.id } : {};
    emit("TRANSFER_OUT", [out], category, "internal", { ...legValues(out), ...link });
    const arrived = emit("TRANSFER_IN", [into], category, "internal", { ...legValues(into), ...link });
    if (!isSame) costless.push(arrived);
  };
  /** Wealthfolio takes the book cost of a linked transfer from its other side. Any other needs the one NDEX prints. */
  const costless: NormalizedActivity[] = [];

  // Each conversion names its counter-account and rate.
  const fxRows = byRule("fx");
  for (const row of fxRows) {
    if (!free(row)) continue;
    const mine = fxDetails(row);
    const other = mine && fxRows.find((r) => {
      const theirs = free(r) && r !== row ? fxDetails(r) : null;
      return theirs && theirs.account === row.accountId && r.accountId === mine.account &&
        sameDays(r, row) && theirs.rate.eq(mine.rate) && convertsAt(row, r, mine.rate);
    });
    if (other) {
      const [out, into] = D(row.amount).isNegative() ? [row, other] : [other, row];
      pair(out, into, "currency-conversion");
    } else unpaired(row, "This currency conversion's other side was not found");
  }

  // Contributions funded from another household account name that account's plan.
  for (const out of byRule("contribution-out")) {
    const target = accountMentioned(out.description);
    const into = rows.find((r) =>
      free(r) && r.code === "CONT" && r.accountId === target && sameDays(r, out) && mayPair(out, r) &&
      D(r.amount).eq(D(out.amount).neg()));
    if (into) pair(out, into, "contribution");
    else unpaired(out, "The registered account that received this contribution was not found");
  }
  for (const row of byRule("contribution").filter(free))
    emit("DEPOSIT", [row], "contribution", "external", cash(row));

  // Withdrawals from a plan land in the same person's cash account.
  const withdrawals = byRule("plan-withdrawal");
  for (const out of withdrawals.filter((r) => D(r.amount).isNegative())) {
    const candidates = withdrawals.filter((r) =>
      free(r) && r.code === out.code && r.accountId !== out.accountId && sameDays(r, out) && mayPair(out, r) &&
      ownerOf(r.accountId) === ownerOf(out.accountId) && D(r.amount).eq(D(out.amount).neg()));
    if (candidates.length === 1) pair(out, candidates[0]!, out.code === "HBP" ? "home-buyers-plan" : "plan-withdrawal");
    else unpaired(out, "The account that received this plan withdrawal was not found");
  }
  for (const row of withdrawals.filter(free)) unpaired(row, "The plan this withdrawal came from was not found");

  // A transfer is internal only when both legs are in the household.
  const transfers = byRule("transfer");
  const fits = (out: SourceRow, r: SourceRow) => !isOut(r) && r.accountId !== out.accountId && sameDays(r, out) && r.symbol === out.symbol &&
    mayPair(out, r) && ownerOf(r.accountId) === ownerOf(out.accountId) &&
    (out.symbol ? D(r.quantity).eq(D(out.quantity).neg())
      : r.currency === out.currency && D(r.amount).eq(D(out.amount).neg()));
  /** All equal transfers of one day that can belong together, directly or through one another. */
  const equalTo = (out: SourceRow): SourceRow[] => {
    const group = new Set([out]);
    for (const a of group) for (const b of transfers) if (free(b) && (fits(a, b) || fits(b, a))) group.add(b);
    return [...group];
  };
  const areOfOneAccount = (rows: SourceRow[]) => new Set(rows.map((r) => r.accountId)).size === 1;
  // What passes through an account on one day has two places to go, until its second step is paired.
  for (let found = true; found;) {
    found = false;
    for (const out of transfers.filter((r) => isOut(r) && free(r))) {
      const arrivals = transfers.filter((r) => free(r) && fits(out, r));
      if (!areOfOneAccount(arrivals)) continue;
      if (out.symbol) {
        // Units take their cost along, and nothing tells which ones came from elsewhere or went there. From one account they all had the same cost.
        const equal = equalTo(out);
        const left = equal.filter(isOut);
        const surplus = left.length - (equal.length - left.length);
        if (surplus < 0 || (surplus > 0 && !areOfOneAccount(left))) continue;
        // Nor for which of several arrivals NDEX printed a cost.
        if (arrivals.length > 1 && correctedCosts.some((r) => costKey(r) === costKey(arrivals[0]!))) continue;
      }
      pair(out, arrivals[0]!, "account-transfer");
      found = true;
    }
  }
  for (const row of transfers.filter(free)) {
    const type = isOut(row) ? "TRANSFER_OUT" : "TRANSFER_IN";
    const a = emit(type, [row], "external-transfer", "external", legValues(row));
    if (row.symbol && type === "TRANSFER_IN") costless.push(a);
  }
  // Equal transfers of one day have a correction each. When NDEX corrects one more than once, the last counts.
  const corrections = groupBy(correctedCosts, costKey);
  for (const [key, arrived] of groupBy(costless, (a) => costKey(a.sources[0]!))) {
    const costs = (corrections.get(key) ?? []).slice(-arrived.length);
    arrived.forEach((a, i) => {
      if (costs[i]) a.unitPrice = D(costs[i].amount).div(D(costs[i].quantity)).abs().toDecimalPlaces(PRICE_DECIMALS).toFixed();
      else a.flags.push("MISSING_COST");
    });
    corrections.delete(key);
  }

  // ---- Rows that stand alone, in report order. ----
  for (const row of rows) {
    if (!free(row)) continue;
    const def = NDEX_CODES[row.code];
    const negative = D(row.amount).isNegative();
    switch (def?.rule) {
      case "buy":
      case "sell": {
        const buying = def.rule === "buy";
        const quantity = D(row.quantity);
        if (quantity.isZero() || quantity.isPositive() !== buying || negative !== buying) {
          claim(row);
          unknown.push(row);
          diagnostics.push(issue("error", "UNEXPECTED_SIGN", row, "This trade's units or cash have an unexpected sign"));
          break;
        }
        emit(buying ? "BUY" : "SELL", [row], "trade", "none", {
          ...cash(row), quantity: quantity.abs().toFixed(),
          unitPrice: D(row.amount).abs().div(quantity.abs()).toDecimalPlaces(PRICE_DECIMALS).toFixed(),
        });
        break;
      }
      case "distribution":
        if (negative) emitSigned(row, "distribution-reversal");
        else emit("DIVIDEND", [row], "distribution", "none", cash(row));
        break;
      case "interest":
        if (negative) emit("FEE", [row], "interest-charged", "none", { subtype: "INTEREST_CHARGE", ...cash(row) });
        else emit("INTEREST", [row], row.symbol ? "fund-interest" : "cash-interest", "none", cash(row));
        break;
      case "interest-reversal": emitSigned(row, "interest-reversal"); break;
      case "management-fee": emitCharge(row, "FEE", "management-fee", "MANAGEMENT_FEE"); break;
      case "custody-fee": emitCharge(row, "FEE", "custody-fee"); break;
      case "service-fee": emitCharge(row, "FEE", "service-fee"); break;
      case "sales-tax":
        emitCharge(row, "TAX", `${row.code.startsWith("GS") ? "gst" : "qst"}-${row.code.endsWith("4") ? "management" : "custody"}`);
        break;
      case "fee-refund":
        if (negative) emitSigned(row, "fee-refund");
        else emit("CREDIT", [row], "fee-refund", "none", { subtype: "REFUND", ...cash(row) });
        break;
      case "rounding": emitSigned(row, "rounding"); break;
      case "deposit":
      case "withdrawal":
        emit(negative ? "WITHDRAWAL" : "DEPOSIT", [row], "bank-transfer", "external", cash(row));
        break;
      case "grant":
        emit(negative ? "WITHDRAWAL" : "DEPOSIT", [row], "government-grant", "external", cash(row));
        break;
      case "split": emitSplit(row); break;
      case "memo":
        claim(row);
        if (D(row.amount).isZero() && row.quantity === null) memos.push({ reason: def.label, sources: [row] });
        else {
          unknown.push(row);
          diagnostics.push(issue("error", "UNEXPECTED_VALUE", row, "This note normally carries no cash or units, but this one does"));
        }
        break;
      default:
        claim(row);
        unknown.push(row);
        diagnostics.push(issue("error", "UNKNOWN_CODE", row, `Activity code "${row.code}" is not known`));
    }
  }

  function emitCharge(row: SourceRow, type: "FEE" | "TAX", category: string, subtype?: string): void {
    if (D(row.amount).isPositive() && !D(row.amount).isZero())
      emit("CREDIT", [row], `${category}-refund`, "none", { subtype: "REFUND", ...cash(row) });
    else emit(type, [row], category, "none", { ...(subtype ? { subtype } : {}), ...cash(row) });
  }

  /** Small corrections: money in is a credit, money out a fee. */
  function emitSigned(row: SourceRow, category: string): void {
    emit(D(row.amount).isNegative() ? "FEE" : "CREDIT", [row], category, "none", cash(row));
  }

  function unpaired(row: SourceRow, message: string): void {
    const out = D(row.amount).isNegative();
    const a = emit(out ? "TRANSFER_OUT" : "TRANSFER_IN", [row], "unpaired-transfer", "external", legValues(row));
    a.flags.push("UNPAIRED_TRANSFER");
    diagnostics.push(issue("warning", "UNPAIRED_TRANSFER", row, `${message}. It is treated as money crossing the household boundary`));
  }

  /** One split can take more than one row, such as the old units out and the new ones in. */
  function emitSplit(row: SourceRow): void {
    const parts = rows.filter((r) => free(r) && r.code === row.code && r.accountId === row.accountId && r.symbol === row.symbol && r.tradeDate === row.tradeDate);
    const added = parts.reduce((s, r) => s.plus(D(r.quantity)), new Decimal(0));
    const held = rows
      .filter((r) => r.accountId === row.accountId && r.symbol === row.symbol && r.tradeDate < row.tradeDate)
      .reduce((s, r) => s.plus(D(r.quantity)), D(options.heldBefore?.(row.accountId, row.symbol!, row.tradeDate, shown)));
    const after = held.plus(added);
    if (held.lte(0) || after.lte(0)) {
      claim(...parts);
      unknown.push(...parts);
      diagnostics.push(issue("error", "SPLIT_WITHOUT_POSITION", row, held.gt(0) && after.isZero()
        ? "This split leaves no units, which Wealthfolio cannot record"
        : "Not all units held before this split are known. Export a report that starts earlier"));
      return;
    }
    // Wealthfolio stores the ratio in the amount field; it moves no cash.
    emit("SPLIT", parts, "split", "none", { amount: after.div(held).toSignificantDigits(RATIO_DIGITS).toFixed(), quantity: added.toFixed() });
  }

  for (const code of new Set(rows.map((r) => r.code)))
    if (NDEX_CODES[code]?.confidence === "inferred" && NDEX_CODES[code]?.rule !== "memo")
      diagnostics.push({
        severity: "info", code: "INFERRED_CODE",
        message: `The meaning of ${code} ("${NDEX_CODES[code]!.label}") is inferred, not confirmed`,
      });

  activities.sort((a, b) => a.sources[0]!.sequence - b.sources[0]!.sequence);
  return { activities, memos, unknown, diagnostics, corrected: new Set([...corrections.values()].map(([r]) => r!.symbol!)) };
}

/** The person or entity part of an NDEX account id: everything but its last character. */
export const ownerOf = (accountId: string): string => accountId.slice(0, -1);

function legValues(row: SourceRow): Partial<NormalizedActivity> {
  return row.symbol
    ? { quantity: D(row.quantity).abs().toFixed() }
    : { amount: D(row.amount).abs().toFixed() };
}

/** Both sides of a transfer have the same trade and settlement date. So does a correction of its book cost. */
const sameDays = (a: SourceRow, b: SourceRow): boolean => a.tradeDate === b.tradeDate && a.settlementDate === b.settlementDate;
const costKey = (r: SourceRow): string =>
  `${r.accountId}|${r.symbol}|${r.tradeDate}|${r.settlementDate}|${D(r.quantity).abs().toFixed()}`;

const isOut = (r: SourceRow): boolean => D(r.symbol ? r.quantity : r.amount).isNegative();

function fxDetails(row: SourceRow): { account: string; rate: Decimal } | null {
  const m = /^[A-Z]{3}\/[A-Z]{3} (\w+) @ ?([\d.]+)$/.exec(row.description);
  return m ? { account: m[1]!, rate: new Decimal(m[2]!) } : null;
}

/** Rates are quoted in CAD per US dollar, whichever way the money moves. */
function convertsAt(a: SourceRow, b: SourceRow, rate: Decimal): boolean {
  if (a.currency === b.currency || D(a.amount).isNegative() === D(b.amount).isNegative()) return false;
  const [usd, cad] = a.currency === "USD" ? [a, b] : [b, a];
  return D(usd.amount).abs().times(rate).minus(D(cad.amount).abs()).abs().lte("0.02");
}

/** The treaty rate is 15%; amounts are rounded to the cent, and small ones more coarsely. */
function isWithholding(gross: Decimal, tax: Decimal): boolean {
  return tax.isNegative() && tax.neg().lt(gross) && tax.neg().minus(gross.times("0.15")).abs().lte("0.02");
}

/** "CONT TO FHSA 9Z-Z12-Q" names account 9ZZ12Q. */
function accountMentioned(description: string): string | null {
  const m = /\b(\w+(?:-\w+)+)$/.exec(description);
  return m ? m[1]!.replace(/-/g, "") : null;
}

function issue(severity: Diagnostic["severity"], code: string, row: SourceRow, message: string): Diagnostic {
  return { severity, code, message, page: row.page, accountId: row.accountId, raw: `${row.code} ${row.description}` };
}

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) map.set(key(item), [...(map.get(key(item)) ?? []), item]);
  return map;
}
