import type { ActivitiesAPI, AlternativeAssetsAPI, PortfolioAPI, StorageAPI } from "@wealthfolio/addon-sdk/host-api";
import Decimal from "decimal.js";
import { mortgageScenarios, type MortgageScenario } from "../retirement/mortgage";
import { pensionOptions, type PensionOption } from "../retirement/pensions";
import { balanceProblem, EXAMPLE_PLAN, planProblems, readPlan, type Plan } from "../retirement/plan";
import { milestones, oasAtRisk, pensioners, type Milestone } from "../retirement/projection";
import { runScenarios, type Scenario } from "../retirement/scenarios";
import { localToday } from "../workflow/schedule";
import { INCOMPLETE, keptRecords, unfinishedBatches } from "./batches";
import type { ImportHost } from "./host";
import { ownerProblem, REGISTRATIONS, summarizeWealth, type AccountWealth, type Registration, type WealthSummary } from "../retirement/wealth";

export interface RetirementHost {
  accounts: Pick<ImportHost["accounts"], "getAll">;
  activities: Pick<ActivitiesAPI, "getAll">;
  portfolio: Pick<PortfolioAPI, "getLatestValuations">;
  alternativeAssets: Pick<AlternativeAssetsAPI, "getAll">;
  storage: Pick<StorageAPI, "get" | "set">;
}

/** A house, mortgage or other item recorded in Wealthfolio outside the accounts. */
export interface OtherAsset { name: string; kind: string; value: string; currency: string; date: string }

export interface Household {
  plan: Plan;
  accounts: AccountWealth[];
  others: OtherAsset[];
  /** Oldest valuation date among the accounts. */
  valuedOn: string | null;
  /** Month the projection starts from. */
  start: string;
  warnings: string[];
}

const PLAN = "plan.retirement";
const BASE = "CAD";

/** The account's plan type, from its group in Wealthfolio, or its name when the group says nothing. */
export function registrationOfAccount(a: { group?: string; name: string }): Registration {
  // Longest first, so that "Spousal RRSP" is not read as "RRSP".
  const known = [...REGISTRATIONS].filter((r) => r !== "Non-registered").sort((x, y) => y.length - x.length);
  for (const text of [a.group ?? "", a.name]) {
    if (/non-registered/i.test(text)) return "Non-registered";
    const hit = known.find((r) => new RegExp(`\\b${r}\\b`, "i").test(text));
    if (hit) return hit;
  }
  return "Non-registered";
}

export async function readHousehold(host: RetirementHost, today = localToday()): Promise<Household> {
  const raw = await host.storage.get(PLAN);
  const plan = raw ? readPlan(raw) : EXAMPLE_PLAN;
  const all = await host.accounts.getAll(true);
  const accounts = all.filter((a) => !a.isArchived);
  const imported = new Set((await keptRecords(host)).flatMap((r) => r.active.map((id) => r.accounts[id])));
  const archived = all.filter((a) => a.isArchived && imported.has(a.id)).map((a) => a.name);
  const valuations = accounts.length ? await host.portfolio.getLatestValuations(accounts.map((a) => a.id)) : [];
  const other = valuations.find((v) => v.baseCurrency !== BASE);
  if (other) throw new Error(`Wealthfolio's base currency is ${other.baseCurrency}. This page needs ${BASE}`);
  const byAccount = new Map(valuations.map((v) => [v.accountId, v]));
  // Wealthfolio stores no value for an account without a single activity, such as one that NDEX lists but never used.
  const empty = new Set<string>();
  for (const a of accounts)
    if (!byAccount.has(a.id) && a.trackingMode !== "HOLDINGS" && !(await host.activities.getAll(a.id)).length) empty.add(a.id);
  return {
    plan,
    accounts: accounts.map((a) => {
      const v = byAccount.get(a.id);
      return {
        id: a.id, name: a.name, registration: registrationOfAccount(a), owner: plan.owners[a.id] ?? null,
        value: empty.has(a.id) ? "0.00" : v && v.valueStatus === "complete" ? new Decimal(v.totalValueBase).toFixed(2) : null,
      };
    }),
    others: (await host.alternativeAssets.getAll()).map((a) => ({
      name: a.name, kind: a.kind.toLowerCase(), value: new Decimal(a.marketValue).abs().toFixed(2), currency: a.currency,
      // Wealthfolio works out today's balance of a loan with a payment plan, but dates it from the last balance that was entered.
      date: a.metadata?.["loan_projection"] ? today : a.valuationDate.slice(0, 10),
    })),
    valuedOn: valuations.map((v) => v.valuationDate.slice(0, 10)).sort()[0] ?? null,
    start: today.slice(0, 7),
    warnings: [
      ...((await unfinishedBatches(host)).size ? [INCOMPLETE] : []),
      ...(archived.length ? [`Not counted, because archived in Wealthfolio: ${archived.join(", ")}. Restore them in Wealthfolio's settings if they still hold anything`] : []),
    ],
  };
}

export async function savePlan(host: Pick<RetirementHost, "storage">, plan: Plan): Promise<void> {
  // Reading it back first refuses anything that could not be opened again.
  const text = JSON.stringify(plan);
  readPlan(text);
  await host.storage.set(PLAN, text);
}

export interface RetirementResult {
  wealth: WealthSummary;
  home: string;
  mortgage: string;
  netWorth: string;
  scenarios: Scenario[];
  milestones: Milestone[];
  mortgages: MortgageScenario[];
  pensions: { person: string; qpp: PensionOption[]; oas: PensionOption[] }[];
  oasAtRisk: number[];
}

/** What stops a calculation: missing owners, values or assumptions. */
export function householdProblems({ accounts, plan, start }: Household): string[] {
  const withMoney = accounts.filter((a) => a.value === null || !new Decimal(a.value).isZero());
  return [
    ...(accounts.length ? [] : ["Wealthfolio has no accounts yet. Import your reports first"]),
    ...withMoney.filter((a) => a.value === null).map((a) => `${a.name}: Wealthfolio has no complete value for it. Check that its holdings have prices`),
    ...withMoney.flatMap((a) => { const p = ownerProblem(a); return p ? [`${a.name}: ${p}`] : []; }),
    ...plan.balances.flatMap((b) => { const p = balanceProblem(b); return p ? [`${b.owner} tax balances: ${p}`] : []; }),
    ...planProblems(plan, start),
  ];
}

export function calculateRetirement(household: Household): RetirementResult {
  const problems = householdProblems(household);
  if (problems.length) throw new Error(problems.join(". "));
  const { plan, accounts, start } = household;
  const wealth = summarizeWealth(accounts, plan);
  const scenarios = runScenarios(plan, wealth.pools, start);
  const base = scenarios[0]!.projection;
  const now = base.months[0]!;
  return {
    wealth, home: now.home.toFixed(2), mortgage: now.mortgage.toFixed(2),
    netWorth: now.netWorth.plus(wealth.resp).toFixed(2), scenarios, milestones: milestones(base, plan.targets),
    mortgages: Number(plan.mortgageBalance) > 0 ? mortgageScenarios(plan, start) : [],
    pensions: pensioners(plan).map((p, i) => ({
      person: i ? "Your spouse" : "You",
      qpp: pensionOptions("qpp", p, Number(plan.planToAge), plan.oasMonthly), oas: pensionOptions("oas", p, Number(plan.planToAge), plan.oasMonthly),
    })),
    oasAtRisk: oasAtRisk(plan, base),
  };
}
