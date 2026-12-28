import Decimal from "decimal.js";

/** Published figures, with their dates. Everything else about a pension is the user's own. */
export const FIGURES = {
  /** Retraite Québec: maximum QPP pension at 65 for pensions starting in 2027. */
  qppMaximum: "1578.42", qppYear: "2027",
  /** Service Canada: full OAS pension at 65, October to December 2026. */
  oasMonthly: "762.50", oasPeriod: "October to December 2026",
  /** Net world income above which OAS is repaid at 15%, for income year 2026. */
  oasThreshold: "95323", oasThresholdYear: "2026",
} as const;

/**
 * What a QPP pension becomes when it starts at another age, as a factor.
 * Before 65 it loses 0.5% to 0.6% a month, the more so the closer it is to the
 * maximum. After 65 it gains 0.7% a month until 72.
 * (Retraite Québec, "Calculation of the retirement pension", form 1036A, step 4.)
 */
export function qppFactor(monthlyAt65: Decimal.Value, startAge: number): Decimal {
  if (startAge < 60 || startAge > 72) throw new Error("A QPP pension starts between 60 and 72");
  const months = Math.round((startAge - 65) * 12);
  if (months >= 0) return new Decimal("0.7").times(months).div(100).plus(1);
  // Retraite Québec compares the base plan alone; the whole pension is the figure people have.
  const share = Decimal.min(1, new Decimal(monthlyAt65).div(FIGURES.qppMaximum));
  const monthly = share.times("0.1").plus("0.5");
  return monthly.times(months).div(100).plus(1);
}

/** 1/40 for each year in Canada after 18, at least 10 years, and 0.6% more for each month after 65, until 70. */
export function oasFactor(startAge: number, yearsInCanada: Decimal.Value): Decimal {
  if (startAge < 65 || startAge > 70) throw new Error("An OAS pension starts between 65 and 70");
  const years = Decimal.min(40, yearsInCanada);
  if (years.lt(10)) return new Decimal(0);
  return years.floor().div(40).times(new Decimal("0.6").times(Math.round((startAge - 65) * 12)).div(100).plus(1));
}

export interface Pensioner {
  birthMonth: number;
  qpp65: string;
  qppAge: number;
  oasAge: number;
  oasYears: string;
  oasLostPct: string;
}

/** Monthly pensions in today's dollars, before tax. The first payment is for the month after the birthday. */
export function pensionsIn(p: Pensioner, month: number, oasMonthly: string): { qpp: Decimal; oas: Decimal } {
  const age = month - p.birthMonth;
  const zero = new Decimal(0);
  return {
    qpp: age > p.qppAge * 12 ? new Decimal(p.qpp65).times(qppFactor(p.qpp65, p.qppAge)) : zero,
    // The pension rises by 10% the month after the 75th birthday.
    oas: age > p.oasAge * 12
      ? new Decimal(oasMonthly).times(oasFactor(p.oasAge, p.oasYears)).times(age > 75 * 12 ? "1.1" : 1).times(new Decimal(100).minus(p.oasLostPct).div(100))
      : zero,
  };
}

export interface PensionOption { age: number; monthly: string; total: string }

/** Each starting age side by side: the monthly pension, and everything received until `planToAge`, in today's dollars. */
export function pensionOptions(kind: "qpp" | "oas", p: Pensioner, planToAge: number, oasMonthly: string): PensionOption[] {
  const ages = kind === "qpp" ? [60, 62, 65, 68, 70, 72] : [65, 66, 67, 68, 69, 70];
  return ages.map((age) => {
    const choice = { ...p, qppAge: kind === "qpp" ? age : p.qppAge, oasAge: kind === "oas" ? age : p.oasAge };
    let total = new Decimal(0);
    for (let m = 1; m <= planToAge * 12; m++) total = total.plus(pensionsIn(choice, p.birthMonth + m, oasMonthly)[kind]);
    return { age, monthly: pensionsIn(choice, p.birthMonth + age * 12 + 1, oasMonthly)[kind].toFixed(2), total: total.toFixed(0) };
  });
}
