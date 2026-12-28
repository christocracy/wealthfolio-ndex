import Decimal from "decimal.js";
import type { UpdateChange, UpdateResult, UpdateStep } from "../persistence/monthly-service";
import type { PerformanceResult } from "../persistence/performance-service";
import { OWNERS, planProblems, readPlan, type Owner, type Plan } from "../retirement/plan";
import { ownerProblem, REGISTRATIONS, type AccountWealth } from "../retirement/wealth";

export const SNAPSHOT_NAME = "ndex-analytics.json";
const FORMAT = "ndex-analytics";
const VERSION = 1;

export interface SnapshotBenchmark {
  name: string;
  weights: { ticker: string; pct: string }[];
  measures: PerformanceResult["own"] | null;
  ahead: string | null;
  problem: string | null;
  /** One value for each date in `history.dates`. */
  values: string[];
}

/**
 * What an assistant may read: totals and results, never the records behind
 * them. Account names and numbers, transactions, holdings and corporate tax
 * balances are left out.
 */
export interface Snapshot {
  format: typeof FORMAT;
  version: typeof VERSION;
  createdAt: string;
  currency: "CAD";
  from: string;
  /** Last day covered by the imported reports. */
  through: string;
  steps: Pick<UpdateStep, "name" | "status">[];
  change: UpdateChange | null;
  performance: Pick<PerformanceResult, "own" | "feeDrag" | "feeRate" | "years" | "returns" | "months" | "periods" | "rateSource"> & { rebalancing: string };
  benchmarks: SnapshotBenchmark[];
  /** The last trading day of each month. */
  history: { dates: string[]; values: string[]; invested: string[] };
  monthEnds: { month: string; date: string; ndex: string; rebuilt: string | null; differencePct: string | null; status: string }[];
  /** How many securities have prices that could not be confirmed against the trades. */
  priceProblems: number;
  wealth: { valuedOn: string | null; groups: { owner: Owner; type: AccountWealth["registration"]; value: string }[] } | null;
  /** Null until the retirement page has everything it needs. */
  plan: Plan | null;
  planStart: string;
  planMissing: string[];
}

export function buildSnapshot(u: UpdateResult): Snapshot {
  const p = u.performance;
  if (!p) throw new Error("There are no returns to save yet. Fix the problem above, then update again");
  const ends = p.dates.flatMap((d, i) => (i === p.dates.length - 1 || p.dates[i + 1]!.slice(0, 7) !== d.slice(0, 7) ? [i] : []));
  const at = (values: string[]) => (values.length ? ends.map((i) => values[i]!) : []);
  const { household: h } = u;
  return {
    format: FORMAT, version: VERSION, createdAt: u.at, currency: "CAD", from: p.from, through: p.to,
    steps: u.steps.map(({ name, status }) => ({ name, status })), change: u.change,
    performance: {
      own: p.own, feeDrag: p.feeDrag, feeRate: p.feeRate, years: p.years, returns: p.returns, months: p.months, periods: p.periods,
      rateSource: p.rateSource, rebalancing: p.settings.rebalancing,
    },
    benchmarks: p.benchmarks.map(({ name, weights, measures, ahead, problem, values }) => ({ name, weights, measures, ahead, problem, values: at(values) })),
    history: { dates: at(p.dates), values: at(p.values), invested: at(p.invested) },
    monthEnds: (u.valuation?.months ?? []).map((m) => ({ month: m.period, date: m.date, ndex: m.reported, rebuilt: m.rebuilt, differencePct: m.differencePct, status: m.status })),
    priceProblems: p.priceProblems.length,
    wealth: h && { valuedOn: h.valuedOn, groups: groupAccounts(h.accounts) },
    // Account ids mean nothing outside Wealthfolio, and no result uses the tax balances.
    plan: u.retirement && h ? { ...h.plan, owners: {}, balances: [] } : null,
    planStart: h?.start ?? "",
    planMissing: u.retirement || !h ? [] : missingFacts(h.accounts, h.plan, h.start),
  };
}

const groupAccounts = (accounts: AccountWealth[]) => OWNERS.flatMap((owner) => REGISTRATIONS.flatMap((type) => {
  const list = accounts.filter((a) => a.owner === owner && a.registration === type && a.value !== null);
  const value = list.reduce((s, a) => s.plus(a.value!), new Decimal(0));
  return value.isZero() ? [] : [{ owner, type, value: value.toFixed(2) }];
}));

/** Like the page's own list, but without account names. */
function missingFacts(accounts: AccountWealth[], plan: Plan, start: string): string[] {
  const held = accounts.filter((a) => a.value === null || Number(a.value) !== 0);
  const [unowned, unpriced] = [held.filter(ownerProblem).length, held.filter((a) => a.value === null).length];
  return [
    ...(unowned ? [`The owner of ${unowned} accounts`] : []), ...(unpriced ? [`A complete value for ${unpriced} accounts`] : []),
    ...planProblems(plan, start),
  ];
}

export function readSnapshot(json: string): Snapshot {
  const raw = JSON.parse(json) as Partial<Snapshot> | null;
  if (raw?.format !== FORMAT) throw new Error("This is not a file saved by the NDEX add-on");
  if (raw.version !== VERSION) throw new Error("This file comes from another version of the NDEX add-on. Save it again from the add-on");
  const s = raw as Snapshot;
  if (s.plan) s.plan = readPlan(JSON.stringify(s.plan));
  return s;
}
