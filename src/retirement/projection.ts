import Decimal from "decimal.js";
import { monthName, monthNumber } from "./months";
import { mortgageSchedule } from "./mortgage";
import { FIGURES, pensionsIn, type Pensioner } from "./pensions";
import { POOLS, taxOn, type Plan, type Pool } from "./plan";

/** One calendar year. Everything is in that year's dollars, and opening plus the changes makes closing. */
export interface YearRow {
  year: number;
  /** At the end of the year. */
  age: number;
  opening: Decimal;
  contributions: Decimal;
  /** After fees and the tax on growth. */
  returns: Decimal;
  /** Left from the sale after costs, mortgage and the next home. When the next home costs more, the rest is withdrawn. */
  houseSale: Decimal;
  /** Pension money not needed for spending. */
  saved: Decimal;
  /** Before tax. */
  withdrawn: Decimal;
  closing: Decimal;
  tax: Decimal;
  /** After tax. */
  pensions: Decimal;
  spending: Decimal;
  /** Mortgage payments made from retirement money, and lump sums. */
  mortgagePaid: Decimal;
  /** Spending and payments that nothing was left to cover. */
  unmet: Decimal;
  home: Decimal;
  mortgage: Decimal;
  /** Withdrawals from companies and RRSPs plus pensions before tax: roughly what counts as income. */
  taxable: Decimal;
  /** Divide by this for today's dollars. */
  prices: Decimal;
}

export interface MonthPoint { month: number; investments: Decimal; home: Decimal; mortgage: Decimal; netWorth: Decimal; contributed: Decimal; prices: Decimal }

export interface Projection {
  years: YearRow[];
  /** The first point is today. */
  months: MonthPoint[];
  retirementMonth: number;
  atRetirement: MonthPoint;
  /** First month that could not be fully paid for. */
  runsOut: number | null;
  end: { investments: Decimal; estate: Decimal; estateAfterTax: Decimal; prices: Decimal };
}

export interface Conditions {
  /** Yearly investment return before fees, in percent, for each month of retirement counted from 0. Null uses the plan's. */
  returnInMonth?: (month: number) => Decimal.Value | null;
}

const ZERO = new Decimal(0);
const share = (pct: Decimal.Value) => new Decimal(pct).div(100);
const MONTH = new Decimal(1).div(12);

/** The tax on growth applies to gains only: losses get no relief. */
function monthlyGrowth(plan: Plan, returnPct: Decimal.Value): Record<Pool, Decimal> {
  const net = share(returnPct).minus(share(plan.feePct));
  const after = (taxPct: string) => (net.gt(0) ? net.times(new Decimal(1).minus(share(taxPct))) : net).plus(1).pow(MONTH);
  return { corporate: after(plan.growthTaxCorporate), nonRegistered: after(plan.growthTaxNonRegistered), rrsp: after("0"), tfsa: after("0") };
}

export const pensioners = (plan: Plan): Pensioner[] => [
  { birthMonth: monthNumber(plan.birthMonth), qpp65: plan.qpp65, qppAge: Number(plan.qppAge), oasAge: Number(plan.oasAge), oasYears: plan.oasYears, oasLostPct: plan.oasLostPct },
  ...(plan.spouseBirthMonth ? [{
    birthMonth: monthNumber(plan.spouseBirthMonth), qpp65: plan.spouseQpp65, qppAge: Number(plan.spouseQppAge),
    oasAge: Number(plan.spouseOasAge), oasYears: plan.spouseOasYears, oasLostPct: plan.spouseOasLostPct,
  }] : []),
];

/**
 * Moves month by month from `start` to the plan's last age. In each month:
 * growth, contributions, mortgage, house sale, then pensions and withdrawals.
 */
export function project(plan: Plan, pools: Record<Pool, Decimal.Value>, start: string, conditions: Conditions = {}): Projection {
  const now = monthNumber(start);
  const birth = monthNumber(plan.birthMonth);
  const last = birth + Number(plan.planToAge) * 12;
  const retirementMonth = Math.max(now + 1, birth + Number(plan.retirementAge) * 12);
  const sale = plan.saleMonth ? monthNumber(plan.saleMonth) : Infinity;
  const order = [plan.firstPool, ...POOLS.filter((p) => p !== plan.firstPool)];
  const keep = Object.fromEntries(POOLS.map((p) => [p, new Decimal(1).minus(taxOn(plan, p))])) as Record<Pool, Decimal>;
  const people = pensioners(plan);
  const pensionKeep = new Decimal(1).minus(share(plan.taxPension));
  const inflation = share(plan.inflationPct).plus(1).pow(MONTH);
  const homeGrowth = share(plan.homeGrowthPct).plus(1).pow(MONTH);
  const mortgage = new Map(mortgageSchedule(plan).map((m) => [m.month, m]));

  const held = Object.fromEntries(POOLS.map((p) => [p, new Decimal(pools[p])])) as Record<Pool, Decimal>;
  const total = () => POOLS.reduce((s, p) => s.plus(held[p]), ZERO);
  const houseFrom = plan.houseAsOf ? monthNumber(plan.houseAsOf) : now;
  let home = new Decimal(plan.homeValue).times(homeGrowth.pow(now - houseFrom));
  let owed = mortgage.get(now)?.balance ?? (houseFrom < now ? ZERO : new Decimal(plan.mortgageBalance));
  let prices = new Decimal(1);
  let contributed = total();
  let runsOut: number | null = null;
  let rateIncome: Decimal | null = null;
  const growthCache = new Map<string, Record<Pool, Decimal>>();
  const growthFor = (pct: Decimal.Value) => {
    const key = String(pct);
    if (!growthCache.has(key)) growthCache.set(key, monthlyGrowth(plan, pct));
    return growthCache.get(key)!;
  };
  const point = (month: number): MonthPoint => ({ month, investments: total(), home, mortgage: owed, netWorth: total().plus(home).minus(owed), contributed, prices });
  const months = [point(now)];
  const years: YearRow[] = [];
  let atRetirement = months[0]!;

  /** Takes from the pools in order. `amount` is before tax when `gross`, and otherwise what must be left after it. */
  const withdraw = (amount: Decimal, gross: boolean, r: YearRow): Decimal => {
    let left = amount;
    let net = ZERO;
    for (const p of order) {
      if (left.lte(0)) break;
      const wanted = gross ? left : left.div(keep[p]);
      const taken = Decimal.min(wanted, held[p]);
      held[p] = held[p].minus(taken);
      const got = taken.times(keep[p]);
      net = net.plus(got);
      left = taken.eq(wanted) ? ZERO : left.minus(gross ? taken : got);
      r.withdrawn = r.withdrawn.plus(taken);
      r.tax = r.tax.plus(taken.minus(got));
      if (p === "corporate" || p === "rrsp") r.taxable = r.taxable.plus(taken);
    }
    return net;
  };

  for (let month = now + 1; month <= last; month++) {
    const year = Math.floor(month / 12);
    if (years[years.length - 1]?.year !== year) {
      years.push({
        year, age: 0, opening: total(), contributions: ZERO, returns: ZERO, houseSale: ZERO, saved: ZERO, withdrawn: ZERO, closing: ZERO, tax: ZERO,
        pensions: ZERO, spending: ZERO, mortgagePaid: ZERO, unmet: ZERO, home, mortgage: owed, prices, taxable: ZERO,
      });
    }
    const r = years[years.length - 1]!;
    const retired = month >= retirementMonth;
    if (month === retirementMonth) atRetirement = months[months.length - 1]!;
    prices = prices.times(inflation);

    const changed = retired ? conditions.returnInMonth?.(month - retirementMonth) : null;
    const growth = growthFor(changed ?? plan.returnPct);
    const before = total();
    for (const p of POOLS) held[p] = held[p].times(growth[p]);
    r.returns = r.returns.plus(total().minus(before));

    if (!retired) {
      const added = new Decimal(plan.contribution).div(12).times(prices);
      held[plan.contributionPool] = held[plan.contributionPool].plus(added);
      contributed = contributed.plus(added);
      r.contributions = r.contributions.plus(added);
    }

    home = home.times(homeGrowth);
    const due = month <= sale ? mortgage.get(month) : undefined;
    owed = due?.balance ?? ZERO;
    // Until retirement the regular payment comes from income the plan does not cover. A lump sum always comes from the portfolio.
    const payments = (due?.lumpSum ?? ZERO).plus(retired ? due?.payment ?? ZERO : ZERO);

    let need = payments;
    if (month === sale) {
      // The next home is priced in today's dollars and follows house prices.
      const next = new Decimal(plan.replacementValue).times(homeGrowth.pow(month - now));
      const left = home.times(new Decimal(1).minus(share(plan.saleCostPct))).minus(owed).minus(next);
      if (left.gte(0)) { held.nonRegistered = held.nonRegistered.plus(left); r.houseSale = r.houseSale.plus(left); }
      else need = need.minus(left);
      [home, owed] = [next, ZERO];
    }

    const grossPension = people.reduce((s, p) => {
      const { qpp, oas } = pensionsIn(p, month, plan.oasMonthly);
      return s.plus(qpp).plus(oas);
    }, ZERO).times(prices);
    r.taxable = r.taxable.plus(grossPension);
    const pension = grossPension.times(pensionKeep);
    r.pensions = r.pensions.plus(pension);
    r.mortgagePaid = r.mortgagePaid.plus(payments);

    let unmet = ZERO;
    if (retired && plan.spendingMode === "rate") {
      rateIncome ??= total().times(share(plan.withdrawalRate)).div(12).div(prices);
      const wanted = rateIncome.times(prices);
      const available = total();
      const net = withdraw(wanted, true, r).plus(pension);
      const covered = withdraw(Decimal.max(0, need.minus(net)), false, r);
      const spent = Decimal.max(0, net.minus(need));
      unmet = available.lt(wanted) ? wanted.minus(available) : Decimal.max(0, need.minus(net).minus(covered));
      r.spending = r.spending.plus(spent);
    } else {
      const spending = !retired ? ZERO
        : new Decimal(month > sale ? plan.spendingAfter : plan.spendingBefore).div(12).times(prices);
      const net = need.plus(spending).minus(pension);
      if (net.gt(0)) {
        unmet = net.minus(withdraw(net, false, r));
        // Division leaves dust far below a cent.
        if (unmet.lt("0.005")) unmet = ZERO;
      } else {
        held.nonRegistered = held.nonRegistered.minus(net);
        r.saved = r.saved.minus(net);
      }
      r.spending = r.spending.plus(Decimal.max(0, spending.minus(unmet)));
    }
    if (unmet.gt(0)) { runsOut ??= month; r.unmet = r.unmet.plus(unmet); }

    Object.assign(r, { age: Math.floor((month - birth) / 12), closing: total(), home, mortgage: owed, prices });
    months.push(point(month));
  }

  const investments = total();
  const estate = investments.plus(home).minus(owed);
  const tax = POOLS.reduce((s, p) => s.plus(held[p].times(new Decimal(1).minus(keep[p]))), ZERO);
  return { years, months, retirementMonth, atRetirement, runsOut, end: { investments, estate, estateAfterTax: estate.minus(tax), prices } };
}

export interface Milestone { target: string; investments: string | null; netWorth: string | null; investmentsToday: string | null }

/** The first month each target is reached. "Today" counts in today's dollars. */
export function milestones(p: Projection, targets: string[]): Milestone[] {
  const first = (test: (m: MonthPoint) => boolean) => { const hit = p.months.find(test); return hit ? monthName(hit.month) : null; };
  return [...targets].sort((a, b) => Number(a) - Number(b)).map((target) => ({
    target, investments: first((m) => m.investments.gte(target)), netWorth: first((m) => m.netWorth.gte(target)),
    investmentsToday: first((m) => m.investments.div(m.prices).gte(target)),
  }));
}

/** Years with OAS where income per person looks high enough for some of it to be repaid. */
export function oasAtRisk(plan: Plan, p: Projection): number[] {
  const people = pensioners(plan).filter((x) => Number(x.oasLostPct) === 0 && Number(x.oasYears) >= 10);
  if (!people.length) return [];
  const first = Math.min(...people.map((x) => x.birthMonth + x.oasAge * 12 + 1));
  return p.years.filter((y) => y.year >= Math.floor(first / 12) && y.taxable.div(pensioners(plan).length).div(y.prices).gt(FIGURES.oasThreshold)).map((y) => y.year);
}
