import Decimal from "decimal.js";
import { OWNERS, taxOn, type Owner, type Plan, type Pool } from "./plan";

export const REGISTRATIONS = ["Non-registered", "TFSA", "RRSP", "Spousal RRSP", "RESP", "FHSA"] as const;
export type Registration = (typeof REGISTRATIONS)[number];

export interface AccountWealth {
  id: string;
  name: string;
  registration: Registration;
  /** CAD. Null when Wealthfolio has no complete value for it. */
  value: string | null;
  owner: Owner | null;
}

const ONE_PERSON = new Set<Registration>(["TFSA", "RRSP", "Spousal RRSP", "FHSA"]);

/** What is wrong with an account's owner, or null. Nothing is assumed: an unnamed owner is a problem. */
export function ownerProblem(a: Pick<AccountWealth, "registration" | "owner">): string | null {
  if (!a.owner) return "Choose an owner";
  const type = `${a.registration === "TFSA" ? "a" : "an"} ${a.registration}`;
  const corporate = a.owner === "OpCo" || a.owner === "HoldCo";
  if (corporate && a.registration !== "Non-registered") return `A company cannot own ${type}`;
  if (a.owner === "Joint" && ONE_PERSON.has(a.registration)) return `Only one person can own ${type}`;
  return null;
}

/** An RESP is meant for a child's studies, so it counts as wealth but not as retirement money. */
export function poolOf(a: Pick<AccountWealth, "registration" | "owner">): Pool | null {
  if (a.registration === "RESP") return null;
  if (a.registration === "TFSA") return "tfsa";
  // Unless it buys a home, an FHSA is taxed like an RRSP.
  if (a.registration !== "Non-registered") return "rrsp";
  return a.owner === "OpCo" || a.owner === "HoldCo" ? "corporate" : "nonRegistered";
}

export interface WealthSummary {
  total: string;
  /** Owner -> registration -> value. */
  byOwner: { owner: Owner; total: string; parts: { registration: Registration; value: string }[] }[];
  pools: Record<Pool, string>;
  resp: string;
  corporate: string;
  /** What the retirement pools would leave after the plan's own tax rates. */
  afterTax: string;
}

const sum = (values: (string | null)[]) => values.reduce<Decimal>((s, v) => s.plus(v ?? 0), new Decimal(0));

export function summarizeWealth(accounts: AccountWealth[], plan: Plan): WealthSummary {
  const inPool = (p: Pool) => sum(accounts.filter((a) => poolOf(a) === p).map((a) => a.value));
  const pools = { nonRegistered: inPool("nonRegistered"), corporate: inPool("corporate"), rrsp: inPool("rrsp"), tfsa: inPool("tfsa") };
  return {
    total: sum(accounts.map((a) => a.value)).toFixed(2),
    byOwner: OWNERS.flatMap((owner) => {
      const own = accounts.filter((a) => a.owner === owner);
      return own.length ? [{
        owner, total: sum(own.map((a) => a.value)).toFixed(2),
        parts: REGISTRATIONS.flatMap((registration) => {
          const list = own.filter((a) => a.registration === registration);
          return list.length ? [{ registration, value: sum(list.map((a) => a.value)).toFixed(2) }] : [];
        }),
      }] : [];
    }),
    pools: { nonRegistered: pools.nonRegistered.toFixed(2), corporate: pools.corporate.toFixed(2), rrsp: pools.rrsp.toFixed(2), tfsa: pools.tfsa.toFixed(2) },
    resp: sum(accounts.filter((a) => a.registration === "RESP").map((a) => a.value)).toFixed(2),
    corporate: pools.corporate.toFixed(2),
    afterTax: (Object.entries(pools) as [Pool, Decimal][]).reduce((s, [p, v]) => s.plus(v.times(new Decimal(1).minus(taxOn(plan, p)))), new Decimal(0)).toFixed(2),
  };
}
