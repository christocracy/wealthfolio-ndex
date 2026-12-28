import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { monthName, monthNumber } from "../../src/retirement/months";
import { monthlyRate, mortgageScenarios, mortgageSchedule, paymentFor } from "../../src/retirement/mortgage";
import { FIGURES, oasFactor, pensionOptions, pensionsIn, qppFactor, type Pensioner } from "../../src/retirement/pensions";
import { cleanNumber, EXAMPLE_PLAN, planProblems, readPlan, stillExamples, type Plan } from "../../src/retirement/plan";
import { milestones, oasAtRisk, project } from "../../src/retirement/projection";
import { affordableSpending, badYears, runScenarios } from "../../src/retirement/scenarios";
import { ownerProblem, poolOf, summarizeWealth, type AccountWealth } from "../../src/retirement/wealth";
import { full, plain, POOLED, START } from "../support/plan";

const only = (amount: string, pool: keyof typeof POOLED = "tfsa") => ({ corporate: "0", nonRegistered: "0", rrsp: "0", tfsa: "0", [pool]: amount });
const mortgage = (change: Partial<Plan> = {}) => plain({
  houseAsOf: START, homeValue: "500000", mortgageBalance: "100000", mortgagePayment: "639.81", mortgageRate: "6", ...change,
});

describe("mortgage", () => {
  it("compounds a fixed rate twice a year and a variable one monthly", () => {
    // Published Canadian tables: 100,000 at 6% over 25 years costs 639.81 a month. Monthly compounding gives 644.30.
    expect(paymentFor(new Decimal(100000), monthlyRate("6", "fixed"), 300).toFixed(2)).toBe("639.81");
    expect(paymentFor(new Decimal(100000), monthlyRate("6", "variable"), 300).toFixed(2)).toBe("644.30");
    expect(monthlyRate("6", "fixed").plus(1).pow(12).toFixed(6)).toBe("1.060900");
  });

  it("ends when its payment says, and repays exactly what was borrowed", () => {
    const s = mortgageSchedule(mortgage());
    expect(Math.abs(s.length - 300)).toBeLessThanOrEqual(1);
    expect(s.at(-1)!.balance.toFixed(2)).toBe("0.00");
    const sum = (f: (m: (typeof s)[number]) => Decimal) => s.reduce((t, m) => t.plus(f(m)), new Decimal(0));
    expect(sum((m) => m.payment).minus(sum((m) => m.interest)).toFixed(2)).toBe("100000.00");
  });

  it("changes the payment but not the end when the rate is renewed", () => {
    const [same, higher] = ["6", "8"].map((renewalRate) => mortgageSchedule(mortgage({ renewalMonth: "2033-06", renewalRate })));
    const at = (s: typeof same, month: string) => s!.find((m) => m.month === monthNumber(month))!;
    expect(at(higher, "2033-06")).toMatchObject({ rate: "6", payment: new Decimal("639.81") });
    expect(at(higher, "2033-07").rate).toBe("8");
    expect(at(higher, "2033-07").payment.gt(700)).toBe(true);
    expect(at(same, "2033-07").payment.minus("639.81").abs().lt(1)).toBe(true);
    expect(higher!.at(-1)!.month).toBe(same!.at(-1)!.month);
  });

  it("moves a variable rate once a year, and takes lump sums off the balance", () => {
    const s = mortgageSchedule(mortgage({ mortgageKind: "variable", mortgagePayment: "650", variableStep: "0.5" }));
    expect([0, 11, 12, 23, 24].map((i) => s[i]!.rate)).toEqual(["6", "6", "6.5", "6.5", "7"]);
    const [without, withLump] = [[], [{ month: "2031-01", amount: "10000" }]].map((lumpSums) => mortgageSchedule(mortgage({ lumpSums })));
    expect(without![6]!.balance.minus(withLump![6]!.balance).toFixed(2)).toBe("10000.00");
    expect(withLump!.length).toBeLessThan(without!.length);
  });

  it("refuses a payment that never clears the balance", () => {
    expect(() => mortgageSchedule(mortgage({ mortgagePayment: "400" }))).toThrow("does not cover the interest");
  });

  it("compares renewals up to the sale", () => {
    const plan = mortgage({ renewalMonth: "2033-06", renewalRate: "6", saleMonth: "2040-06" });
    const [base, lower, higher] = mortgageScenarios(plan, START);
    const s = mortgageSchedule(plan);
    expect(base!.balanceAtSale).toBe(s.find((m) => m.month === monthNumber("2040-06"))!.balance.toFixed(2));
    expect(base!.interest).toBe(s.slice(0, 120).reduce((t, m) => t.plus(m.interest), new Decimal(0)).toFixed(2));
    expect(Number(lower!.payment)).toBeLessThan(Number(base!.payment));
    expect(Number(higher!.payment)).toBeGreaterThan(Number(base!.payment));
  });
});

describe("QPP and OAS", () => {
  const person: Pensioner = { birthMonth: monthNumber("1970-06"), qpp65: "1000", qppAge: 65, oasAge: 65, oasYears: "40", oasLostPct: "0" };
  const oas = (change: Partial<Pensioner>, age: number, month = 1) => pensionsIn({ ...person, ...change }, person.birthMonth + age * 12 + month, FIGURES.oasMonthly).oas.toFixed(2);

  it("gives Retraite Québec's published 2027 maximums at 60, 65 and 72", () => {
    const max = FIGURES.qppMaximum;
    expect([60, 65, 72].map((a) => qppFactor(max, a).times(max).toFixed(2))).toEqual(["1010.19", "1578.42", "2506.53"]);
    // A small pension loses close to 0.5% a month, not 0.6%.
    expect(qppFactor("0", 60).toFixed(4)).toBe("0.7000");
    expect(() => qppFactor(max, 59)).toThrow();
  });

  it("gives Service Canada's published amounts at 65, 70 and 75", () => {
    expect([oas({}, 65), oas({ oasAge: 70 }, 70), oas({}, 75)]).toEqual(["762.50", "1037.00", "838.75"]);
    expect(oasFactor(65, "20").toFixed(2)).toBe("0.50");
    expect(oasFactor(65, "9").toFixed(2)).toBe("0.00");
    expect(oas({ oasLostPct: "100" }, 66)).toBe("0.00");
  });

  it("starts in the month after the birthday, not before", () => {
    expect([oas({}, 65, 0), oas({}, 65, 1)]).toEqual(["0.00", "762.50"]);
  });

  it("totals each starting age", () => {
    const at65 = pensionOptions("oas", person, 85, "100").find((o) => o.age === 65)!;
    // 120 months at 100, then 120 at 110.
    expect(at65).toEqual({ age: 65, monthly: "100.00", total: "25200" });
  });
});

describe("projection", () => {
  it("compounds the return after fees and tax on growth", () => {
    const year = (plan: Plan, pool: keyof typeof POOLED) => project(plan, only("100000", pool), START).months[12]!.investments.toFixed(2);
    const plan = plain({ returnPct: "6", feePct: "1", growthTaxCorporate: "20" });
    expect(year(plan, "tfsa")).toBe("105000.00");
    expect(year(plan, "corporate")).toBe("104000.00");
    expect(year(plain({ returnPct: "-10", growthTaxCorporate: "20" }), "corporate")).toBe("90000.00");
  });

  it("explains every dollar of every year", () => {
    for (const plan of [full(), full({ spendingMode: "rate" }), full({ spendingBefore: "150000", spendingAfter: "150000" }), full({ replacementValue: "2000000" })]) {
      const p = project(plan, POOLED, START);
      expect(p.years.length).toBeGreaterThan(30);
      let before = new Decimal("1190000");
      for (const y of p.years) {
        expect(y.opening.toFixed(4), String(y.year)).toBe(before.toFixed(4));
        expect(y.opening.plus(y.contributions).plus(y.returns).plus(y.houseSale).plus(y.saved).minus(y.withdrawn).minus(y.closing).abs().lt("0.0001"), String(y.year)).toBe(true);
        // Whatever comes in is taxed, spent, put on the mortgage or saved. Buying a dearer home is the one other use.
        if (y.year !== 2038 || Number(plan.replacementValue) < 1e6)
          expect(y.withdrawn.plus(y.pensions).minus(y.tax).minus(y.spending).minus(y.mortgagePaid).minus(y.saved).abs().lte(y.unmet.plus("0.0001")), String(y.year)).toBe(true);
        before = y.closing;
      }
    }
  });

  it("takes enough to leave the wanted amount after tax, from the pools in order", () => {
    const plan = plain({ retirementAge: "60", spendingBefore: "12000", taxNonRegistered: "20", taxRrsp: "50" });
    const p = project(plan, { ...only("7500", "nonRegistered"), rrsp: "100000" }, START);
    // 7,500 leaves 6,000 at 20%. The other 6,000 needs 12,000 at 50%.
    const first = p.years.slice(0, 2);
    const until = p.months[12]!;
    expect(until.investments.toFixed(2)).toBe("88000.00");
    expect(first[0]!.spending.toFixed(2)).toBe("6000.00");
    expect(first[0]!.tax.toFixed(2)).toBe("1500.00");
  });

  it("raises spending with prices, and says when the money runs out", () => {
    const p = project(plain({ retirementAge: "60", spendingBefore: "12000", inflationPct: "2" }), only("60000"), START);
    expect(p.years[2]!.spending.gt(p.years[1]!.spending)).toBe(true);
    const flat = project(plain({ retirementAge: "60", spendingBefore: "12000" }), only("60000"), START);
    expect(monthName(flat.runsOut!)).toBe("2035-07");
    expect(project(plain({ retirementAge: "60", spendingBefore: "12000" }), only("400000"), START).runsOut).toBeNull();
  });

  it("withdraws a share of the portfolio when asked to", () => {
    const p = project(plain({ retirementAge: "60", spendingMode: "rate", withdrawalRate: "4", taxCorporate: "25" }), only("1200000", "corporate"), START);
    expect(p.months[12]!.investments.toFixed(2)).toBe("1152000.00");
    expect(p.years[1]!.spending.toFixed(2)).toBe("36000.00");
    expect(p.years[1]!.tax.toFixed(2)).toBe("12000.00");
  });

  it("pays off the mortgage from the sale and invests the rest", () => {
    const plan = plain({ houseAsOf: START, homeValue: "500000", saleMonth: "2031-06", saleCostPct: "5", replacementValue: "200000", mortgageBalance: "120000", mortgagePayment: "1000" });
    const p = project(plan, only("0"), START);
    // 500,000 less 25,000 costs, 108,000 still owed and 200,000 for the next home.
    expect(p.months[11]!.investments.toFixed(2)).toBe("0.00");
    expect(p.months[12]).toMatchObject({ investments: new Decimal(167000), home: new Decimal(200000), mortgage: new Decimal(0) });
    expect(p.months[12]!.netWorth.toFixed(2)).toBe("367000.00");
  });

  it("uses outside income for the mortgage before retirement, and the portfolio after it", () => {
    const plan = plain({ retirementAge: "61", houseAsOf: START, homeValue: "500000", mortgageBalance: "120000", mortgagePayment: "1000" });
    const p = project(plan, only("100000"), START);
    expect([11, 12, 13].map((i) => p.months[i]!.investments.toFixed(0))).toEqual(["100000", "99000", "98000"]);
  });

  it("finds milestones, in future and today's dollars", () => {
    const p = project(plain({ returnPct: "10", inflationPct: "5" }), only("1000000"), START);
    const [near, far] = milestones(p, ["9000000000", "1100000"]).reverse();
    expect(far!.target).toBe("1100000");
    expect(far!.investments).toBe("2031-06");
    expect(far!.investmentsToday! > "2031-06").toBe(true);
    expect(near!.investments).toBeNull();
  });

  it("warns when income could cost some OAS", () => {
    const rich = full({ spendingBefore: "400000", spendingAfter: "400000", firstPool: "corporate" });
    const p = project(rich, only("20000000", "corporate"), START);
    expect(oasAtRisk(rich, p)[0]).toBe(2035);
    expect(oasAtRisk(full(), project(full(), POOLED, START))).toEqual([]);
    expect(oasAtRisk({ ...rich, oasLostPct: "50", spouseOasLostPct: "50" }, p)).toEqual([]);
  });
});

describe("stress tests", () => {
  it("changes only the order of the returns", () => {
    const run = (change: Partial<Plan>) => {
      const plan = plain({ retirementAge: "60", returnPct: "5", ...change });
      const base = project(plan, only("1000000"), START);
      const bad = badYears(plan, base.months.length - 1)!;
      return [base, project(plan, only("1000000"), START, bad.first), project(plan, only("1000000"), START, bad.last)].map((p) => p.end.investments);
    };
    const [even, first, last] = run({});
    expect(first!.toFixed(2)).toBe(even!.toFixed(2));
    expect(last!.toFixed(2)).toBe(even!.toFixed(2));
    const [, spentFirst, spentLast] = run({ spendingBefore: "50000" });
    expect(spentFirst!.lt(spentLast!.times("0.6"))).toBe(true);
  });

  it("finds the most that can be spent", () => {
    // 1,200,000 over 300 months, with nothing earned.
    const plan = plain({ retirementAge: "60" });
    const amount = affordableSpending(plan, only("1200000"), START)!;
    expect(amount).toBe("48000");
    const lasts = (n: number) => project({ ...plan, spendingBefore: String(n) }, only("1200000"), START).runsOut === null;
    expect([lasts(Number(amount)), lasts(Number(amount) + 100)]).toEqual([true, false]);
  });

  it("makes every harsher case worse than the plan", () => {
    const all = runScenarios(full(), POOLED, START);
    expect(all.map((s) => s.id)).toEqual(["base", "low", "bad-first", "bad-last", "crash", "inflation", "keep-house"]);
    const spend = (id: string) => Number(all.find((s) => s.id === id)!.affordable);
    for (const id of ["low", "bad-first", "crash", "inflation"]) expect(spend(id), id).toBeLessThan(spend("base"));
    expect(spend("bad-last")).toBeGreaterThan(spend("bad-first"));
  });
});

describe("the plan", () => {
  it("reads amounts the way people type them", () => {
    expect(["$1,234.50", "1 234,50 $", "3.25%", "1,234", "12,5", "−20"].map(cleanNumber)).toEqual(["1234.50", "1234.50", "3.25", "1234", "12.5", "-20"]);
  });

  it("asks for what is missing instead of assuming it", () => {
    expect(planProblems(EXAMPLE_PLAN, START).join()).toContain("Your birth month");
    expect(planProblems(full(), START)).toEqual([]);
    expect(planProblems(full({ houseAsOf: "" }), START).join()).toContain("Date of the house");
    expect(planProblems(full({ renewalRate: "" }), START).join()).toContain("Rate after renewal");
    expect(planProblems(full({ saleMonth: "2029-01" }), START).join()).toContain("must be after 2030-06");
    expect(planProblems(full({ qppAge: "59" }), START).join()).toContain("between 60 and 72");
    expect(planProblems(full({ spendingBefore: "" }), START).join()).toContain("Spending before the sale");
    expect(planProblems(full({ planToAge: "60" }), START).join()).toContain("Plan until age");
  });

  it("names every value that is still an example", () => {
    expect(stillExamples(EXAMPLE_PLAN)).toContain("tax on corporate withdrawals");
    expect(stillExamples({ ...EXAMPLE_PLAN, taxCorporate: "38" })).not.toContain("tax on corporate withdrawals");
  });

  it("refuses a file it does not understand", () => {
    expect(readPlan(JSON.stringify({ birthMonth: "1970-06" }))).toEqual({ ...EXAMPLE_PLAN, birthMonth: "1970-06" });
    expect(() => readPlan('{"homeVal":"1"}')).toThrow('Unknown field "homeVal"');
    for (const bad of [ '{"homeValue":1}', "[]", '{"spendingMode":"guess"}', '{"owners":{"a":"Trust"}}', '{"lumpSums":[{"month":"2031-01"}]}', '{"balances":[{"owner":"OpCo"}]}'])
      expect(() => readPlan(bad), bad).toThrow();
  });
});

describe("who owns what", () => {
  const account = (registration: AccountWealth["registration"], owner: AccountWealth["owner"], value = "100.10"): AccountWealth => ({ id: registration + owner, name: "x", registration, owner, value });
  it("accepts only owners the account type allows", () => {
    expect(ownerProblem(account("TFSA", "HoldCo"))).toBe("A company cannot own a TFSA");
    expect(ownerProblem(account("RRSP", "Joint"))).toBe("Only one person can own an RRSP");
    expect(ownerProblem(account("Non-registered", null))).toBe("Choose an owner");
    expect(ownerProblem(account("RESP", "Joint"))).toBeNull();
    expect(ownerProblem(account("Non-registered", "OpCo"))).toBeNull();
  });

  it("adds up by owner and by tax treatment, leaving an RESP out of retirement money", () => {
    const list = [account("Non-registered", "OpCo"), account("Non-registered", "HoldCo"), account("Non-registered", "Joint"), account("FHSA", "Spouse"), account("TFSA", "Personal"), account("RESP", "Personal", "50")];
    expect(list.map(poolOf)).toEqual(["corporate", "corporate", "nonRegistered", "rrsp", "tfsa", null]);
    const s = summarizeWealth(list, plain({ taxCorporate: "50" }));
    expect(s).toMatchObject({ total: "550.50", resp: "50.00", corporate: "200.20", afterTax: "400.40" });
    expect(s.byOwner.reduce((t, o) => t.plus(o.total), new Decimal(0)).toFixed(2)).toBe(s.total);
  });
});
