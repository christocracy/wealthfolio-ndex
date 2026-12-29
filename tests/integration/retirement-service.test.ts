import { beforeEach, describe, expect, it } from "vitest";
import { INCOMPLETE } from "../../src/persistence/batches";
import { calculateRetirement, householdProblems, readHousehold, registrationOfAccount, savePlan } from "../../src/persistence/retirement-service";
import type { Owner, Plan } from "../../src/retirement/plan";
import { leaveUnfinished } from "../support/cut-off";
import { FakeHost } from "../support/fake-host";
import { full } from "../support/plan";

const TODAY = "2030-06-15";
let host: FakeHost;
const ACCOUNTS: [string, string, string, Owner][] = [
  ["Cash-D", "Non-registered", "700000.10", "HoldCo"], ["Cash-F", "Non-registered", "150000.20", "Joint"], ["RRSP-M", "RRSP", "250000", "Personal"],
  ["TFSA-N", "TFSA", "90000", "Spouse"], ["RESP-P", "RESP", "40000", "Joint"],
];
const owners = () => Object.fromEntries(host.accountRows.map((a, i) => [a.id, ACCOUNTS[i]![3]]));
const read = () => readHousehold(host, TODAY);
const save = (change: Partial<Plan> = {}) => savePlan(host, full({ owners: owners(), ...change }));

beforeEach(async () => {
  host = new FakeHost();
  for (const [name, group, total] of ACCOUNTS) {
    const a = await host.accounts.create({ name, group, currency: "CAD", isActive: true, isArchived: false });
    host.worth.set(a.id, { total });
  }
});

describe("the retirement page", () => {
  it("counts every account once, and the RESP only as wealth", async () => {
    await save();
    const r = calculateRetirement(await read());
    expect(r.wealth).toMatchObject({ total: "1230000.30", corporate: "700000.10", resp: "40000.00" });
    expect(r.scenarios[0]!.projection.months[0]!.investments.toFixed(2)).toBe("1190000.30");
    expect(Number(r.netWorth)).toBeCloseTo(1230000.3 + Number(r.home) - Number(r.mortgage), 2);
    // The house and mortgage were read in March: three months have passed.
    expect(Number(r.home)).toBeGreaterThan(800000);
    expect(Number(r.mortgage)).toBeLessThan(300000);
  });

  it("asks who owns an account instead of guessing", async () => {
    const [first, ...rest] = Object.entries(owners());
    await save({ owners: Object.fromEntries(rest) });
    const h = await read();
    expect(householdProblems(h)).toEqual(["Cash-D: Choose an owner"]);
    expect(() => calculateRetirement(h)).toThrow("Choose an owner");
    // An empty account does not hold up the plan.
    host.worth.set(first![0], { total: "0" });
    expect(householdProblems(await read())).toEqual([]);
  });

  it("stops when Wealthfolio cannot value an account, or uses another currency", async () => {
    await save();
    const id = host.accountRows[1]!.id;
    host.worth.set(id, { total: "10", status: "partialUnpriced" });
    expect(householdProblems(await read()).join()).toContain("Cash-F: Wealthfolio has no complete value");
    // It has not calculated an account yet, unless that account never had an activity.
    host.worth.delete(id);
    host.rows = [{ id: "act", accountId: id, date: "2030-01-02" }] as never;
    expect(householdProblems(await read()).join()).toContain("Cash-F: Wealthfolio has no complete value");
    host.rows = [];
    expect((await read()).accounts.find((a) => a.id === id)!.value).toBe("0.00");
    expect(householdProblems(await read())).toEqual([]);
    host.accountRows[1]!.trackingMode = "HOLDINGS";
    expect(householdProblems(await read()).join()).toContain("Cash-F: Wealthfolio has no complete value");
    host.worth.set(id, { total: "10", base: "USD" });
    await expect(read()).rejects.toThrow("base currency is USD");
  });

  it("says so while an import is not finished", async () => {
    expect((await read()).warnings).toEqual([]);
    await leaveUnfinished(host);
    expect((await read()).warnings).toEqual([INCOMPLETE]);
  });

  it("names an archived account, also when the import that used it is not finished", async () => {
    const [used] = host.accountRows;
    await leaveUnfinished(host, used!.id);
    used!.isArchived = true;
    expect((await read()).warnings).toEqual([INCOMPLETE, expect.stringMatching(/^Not counted, because archived in Wealthfolio: Cash-D\. /)]);
  });

  it("does not mention an archived account that no import used", async () => {
    host.accountRows[1]!.isArchived = true;
    const h = await read();
    expect([h.accounts.length, h.warnings]).toEqual([4, []]);
  });

  it("keeps corporate balances as a record and never calculates with them", async () => {
    const figures = async () => { const { oasAtRisk, ...r } = calculateRetirement(await read()); return JSON.stringify([oasAtRisk, r]); };
    await save();
    const without = await figures();
    const balances = [{ owner: "HoldCo" as const, asOf: "2029-12-31", cda: "123456.78", grip: "1", eligibleRdtoh: "2", nonEligibleRdtoh: "3" }];
    await save({ balances });
    expect((await read()).plan.balances).toEqual(balances);
    expect(await figures()).toBe(without);
    await save({ balances: [{ ...balances[0]!, cda: "" }] });
    expect(householdProblems(await read()).join()).toContain("HoldCo tax balances");
  });

  it("offers a recorded house and mortgage without counting them", async () => {
    host.others = [
      { id: "h", kind: "PROPERTY", name: "Home", currency: "CAD", marketValue: "810000", valuationDate: "2030-05-01T00:00:00Z" },
      { id: "l", kind: "LIABILITY", name: "Loan", currency: "CAD", marketValue: "-290000", valuationDate: "2030-05-01" },
      // Today's balance, worked out from its payments.
      { id: "m", kind: "liability", name: "Mortgage", currency: "CAD", marketValue: "270000.5", valuationDate: "2025-06-15T12:00:00Z", metadata: { loan_projection: "{}" } },
    ];
    await save({ homeValue: "0", saleMonth: "", mortgageBalance: "0", houseAsOf: "" });
    const h = await read();
    expect(h.others.map((o) => [o.kind, o.value, o.date])).toEqual([["property", "810000.00", "2030-05-01"], ["liability", "290000.00", "2030-05-01"], ["liability", "270000.50", TODAY]]);
    expect(calculateRetirement(h).netWorth).toBe("1230000.30");
  });

  it("changes nothing but its own setting, and sends nothing online", async () => {
    const before = JSON.stringify([host.rows, host.accountRows]);
    await save();
    calculateRetirement(await read());
    expect(JSON.stringify([host.rows, host.accountRows])).toBe(before);
    expect([...host.kv.keys()]).toEqual(["plan.retirement"]);
    expect([host.requests, host.lookups]).toEqual([[], []]);
  });

  it("gives the same answer every time", async () => {
    await save();
    const h = await read();
    expect(JSON.stringify(calculateRetirement(h))).toBe(JSON.stringify(calculateRetirement(h)));
  });

  it("reads the plan type from the group, then from the name", () => {
    expect([{ group: "Spousal RRSP", name: "x" }, { group: "Mine", name: "My TFSA" }, { group: "Non-registered", name: "old RRSP" }, { name: "Broker" }, { group: "1234-5678 Quebec Inc", name: "Non-registered CAD 9ZZ1D" }].map(registrationOfAccount))
      .toEqual(["Spousal RRSP", "TFSA", "Non-registered", "Non-registered", "Non-registered"]);
  });
});
