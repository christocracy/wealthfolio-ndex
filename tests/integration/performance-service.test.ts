import { beforeEach, describe, expect, it } from "vitest";
import { parseDocument } from "../../src/ingestion/parse-document";
import { DEFAULT_SETTINGS } from "../../src/performance/benchmark";
import { commitImport, planImport } from "../../src/persistence/import-service";
import { calculatePerformance, gapWarning, saveSettings } from "../../src/persistence/performance-service";
import { FakeHost } from "../support/fake-host";
import { activityPdf, performancePdf, type MonthSpec, type Row } from "../support/ndex-pdf";
import { account, activity } from "../support/scenario";

const TICKERS = ["VFV.TO", "XIC.TO", "XEQT.TO", "GLD", "XBB.TO", "XDG.TO", "XEI.TO", "BAM.TO", "BN.TO", "CSU.TO", "DOL.TO", "ENB.TO", "FTS.TO", "CNR.TO", "TD.TO"];
const DATES = Array.from({ length: 59 }, (_, i) => new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10));
let host: FakeHost;

beforeEach(async () => {
  host = new FakeHost();
  for (const [id, close] of [["CLF|CAD", 18], ["CLF|USD", 75], ["ZCS|CAD", 14], ["VCIT|USD", 82], ["XLB|USD", 50], ["EWL|USD", 45]] as const)
    host.priceTable.set(id, DATES.map((d) => [d, close] as const));
  host.bankOfCanada = DATES.map((d) => [d, "1.4000"]);
  host.benchmarkPrices = new Map(TICKERS.map((t) => [t, ["2029-12-28", ...DATES].map((d): [string, number] => [d, 10])]));
  const documents = [
    await parseDocument("a.pdf", await activityPdf(activity())),
    await parseDocument("p.pdf", await performancePdf([["February 2030", "70,000", "0", "0", "0", "71,000", "1,000", "1.43%", "2.00%"]])),
  ];
  await commitImport(host, await planImport(host, documents));
});

const BOUGHT = (year: string): Row[] => [[`${year}/01/04`, `${year}/01/04`, "", "EFT", "ETIN", "", "50,000.00"], [`${year}/01/05`, `${year}/01/05`, "ZCS", "BMO SHORT CORP BD INDX ETF", "BUY", "1,000", "-14,000.00"]];
const cashOnly = async (rows: Row[], over = {}) => {
  host.rows = []; host.accountRows = []; host.kv.clear();
  const pdf = await activityPdf(activity({ accounts: [account("9ZZ1D", "Cash-D", "CAD", rows)], ...over }));
  await commitImport(host, await planImport(host, [await parseDocument("a.pdf", pdf)]));
};

describe("performance", () => {
  it("accounts for every dollar: opening, flows and gain make the closing value", async () => {
    const r = await calculatePerformance(host);
    for (const y of r.years) {
      const cents = (v: string) => Math.round(Number(v) * 100);
      expect(cents(y.opening) + cents(y.cashIn) + cents(y.cashOut) + cents(y.securities) + cents(y.gain)).toBe(cents(y.closing));
      expect(Object.values(y.fees).reduce((s, v) => s + cents(v), 0)).toBe(cents(y.feesTotal));
    }
    expect(r.years.at(-1)!.closing).toBe(r.own.finalValue);
    expect(r.values.at(-1)).toBe(r.own.finalValue);
    // Two months are too short for a yearly rate.
    expect(r.own).toMatchObject({ twrAnnual: null, xirr: null });
    // A benchmark whose price never moves ends with exactly the money put in.
    expect(r.benchmarks).toHaveLength(8);
    for (const b of r.benchmarks) expect(b, b.name).toMatchObject({ problem: null, measures: { finalValue: r.invested.at(-1), twr: "0.00" } });
  });

  it("counts a deposit on the last weekend of a year in the year whose closing value holds it", async () => {
    // 31 December 2028 is a Sunday. The price never changes, so nothing is gained or lost.
    const weekdays = Array.from({ length: 62 }, (_, i) => new Date(Date.UTC(2028, 11, 1 + i))).filter((d) => d.getUTCDay() % 6).map((d) => d.toISOString().slice(0, 10));
    host.priceTable = new Map([["ZCS|CAD", weekdays.map((d) => [d, 14] as const)]]);
    host.bankOfCanada = weekdays.map((d) => [d, "1.4000"]);
    await cashOnly([
      ["2028/12/04", "2028/12/04", "", "EFT", "ETIN", "", "50,000.00"],
      ["2028/12/05", "2028/12/06", "ZCS", "BMO SHORT CORP BD INDX ETF", "BUY", "1,000", "-14,000.00"],
      ["2028/12/31", "2028/12/31", "", "EFT", "ETIN", "", "10,000.00"],
    ], { start: "December 1, 2028", end: "January 31, 2029", openingDate: "2028/11/30", closingDate: "2029/01/31" });
    const { years } = await calculatePerformance(host);
    expect(years.map((y) => [y.year, y.cashIn, y.gain, y.closing])).toEqual([["2028", "60000.00", "0.00", "60000.00"], ["2029", "0.00", "0.00", "60000.00"]]);
  });

  it("leaves out money that came after the last price, instead of calling it a loss", async () => {
    const before = await calculatePerformance(host);
    // 500 came in on the 24th.
    for (const [id, days] of host.priceTable) host.priceTable.set(id, days.filter(([d]) => d <= "2030-02-20"));
    const r = await calculatePerformance(host);
    expect([r.to, before.to]).toEqual(["2030-02-20", "2030-02-28"]);
    expect(Number(before.years[0]!.cashIn) - Number(r.years[0]!.cashIn)).toBe(500);
    expect(r.years[0]!.gain).toBe((Number(r.values.at(-1)) - Number(r.invested.at(-1))).toFixed(2));
  });

  it("says in words that prices or exchange rates have not come yet, and why", async () => {
    await cashOnly([["2030/01/02", "2030/01/02", "", "EFT", "ETIN", "", "50,000.00"], ["2030/01/03", "2030/01/04", "ZCS", "BMO SHORT CORP BD INDX ETF", "BUY", "1,000", "-14,000.00"]]);
    host.priceTable.clear();
    await expect(calculatePerformance(host)).rejects.toThrow("There are no market prices yet, so no day can be valued");
    await cashOnly([["2030/01/02", "2030/01/02", "", "EFT", "ETIN", "", "50,000.00"]], { accounts: [account("9ZZ1F", "Cash USD-F", "USD", [["2030/01/02", "2030/01/02", "", "EFT", "ETIN", "", "5,000.00"]])] });
    host.bankOfCanada = Object.assign(new Error("refused"), { code: "ADDON_HOST_NOT_APPROVED" });
    host.exchangeRates.getRatesForDates = async (pairs) => pairs.map((p) => ({ ...p, rate: null as never, error: "No rate" as never }));
    await expect(calculatePerformance(host)).rejects.toThrow(/exchange rate for 2030-01-02\. .*not approved to contact the Bank of Canada/);
  });

  it("changes no account or activity, and sends only dates and benchmark tickers", async () => {
    const before = JSON.stringify([host.rows, host.accountRows, [...host.kv]]);
    host.requests = [];
    await calculatePerformance(host);
    expect(JSON.stringify([host.rows, host.accountRows, [...host.kv]])).toBe(before);
    expect(host.requests.filter((u) => u.includes("bankofcanada"))).toHaveLength(1);
    expect(host.requests.filter((u) => u.includes("yahoo")).map((u) => decodeURIComponent(new URL(u).pathname.split("/").pop()!)).sort()).toEqual([...TICKERS].sort());
  });

  it("still shows your own returns when Yahoo Finance is not approved, after asking once", async () => {
    host.benchmarkPrices = Object.assign(new Error("refused"), { code: "ADDON_HOST_NOT_APPROVED" });
    host.requests = [];
    const r = await calculatePerformance(host);
    expect(r.own.finalValue).toMatch(/^\d+\.\d\d$/);
    expect(new Set(r.benchmarks.map((b) => b.problem))).toEqual(new Set(["Not approved to contact Yahoo Finance"]));
    expect(r.warnings).toEqual([expect.stringMatching(/cannot simulate the benchmarks. To approve it, open Settings/)]);
    expect(host.requests.filter((u) => u.includes("yahoo"))).toHaveLength(1);
  });

  it("says so when Yahoo Finance cannot be reached", async () => {
    host.benchmarkPrices = new Error("The operation could not be completed.");
    const r = await calculatePerformance(host);
    expect(r.own.finalValue).toMatch(/^\d+\.\d\d$/);
    expect(new Set(r.benchmarks.map((b) => b.problem))).toEqual(new Set(["Yahoo Finance could not be reached"]));
  });

  it("loses only the benchmarks that use a ticker with no prices", async () => {
    (host.benchmarkPrices as Map<string, never>).delete("DOL.TO");
    const r = await calculatePerformance(host);
    expect(r.benchmarks.filter((b) => b.problem).map((b) => [b.id, b.problem])).toEqual(["boring", "boring-risk"].map((id) => [id, "Yahoo Finance answered 404 for DOL.TO"]));
  });

  it("remembers the benchmark settings, and refuses ones it cannot use", async () => {
    (host.benchmarkPrices as Map<string, [string, number][]>).set("VEQT.TO", DATES.map((d) => [d, 5]));
    await saveSettings(host, { ...DEFAULT_SETTINGS, equity: "VEQT.TO", equityPct: "80", rebalancing: "quarterly" });
    const r = await calculatePerformance(host);
    expect(r.settings).toMatchObject({ equity: "VEQT.TO", rebalancing: "quarterly" });
    expect(r.benchmarks.find((b) => b.id === "balanced")).toMatchObject({ name: "80/20 stocks and bonds", problem: null });
    const own = { id: "mine-1", name: "Old advisor", weights: [{ ticker: "GLD", pct: "40" }, { ticker: "XIC.TO", pct: "60" }] };
    await saveSettings(host, { ...DEFAULT_SETTINGS, portfolios: [own] });
    expect((await calculatePerformance(host)).benchmarks.at(-1)).toMatchObject({ ...own, problem: null, measures: { twr: "0.00" } });
    await expect(saveSettings(host, { ...DEFAULT_SETTINGS, portfolios: [{ ...own, weights: own.weights.slice(1) }] })).rejects.toThrow(/add up to 60/);
    await expect(saveSettings(host, { ...DEFAULT_SETTINGS, equityPct: "120" })).rejects.toThrow(/between 0 and 100/);
  });

  it("applies a split once, also when each account got whole units and some cash", async () => {
    // 3 for 2 on January 25. The provider rewrote the older prices: 30 before is 20 now.
    host.priceTable.set("ZCS|CAD", DATES.map((d) => [d, 20] as const));
    const rows = (money: string, units: string, paid: string, added: string, inLieu: string): Row[] => [
      ["2030/01/02", "2030/01/02", "", "EFT", "ETIN", "", money],
      ["2030/01/03", "2030/01/04", "ZCS", "BMO SHORT CORP BD INDX ETF", "BUY", units, paid],
      ["2030/01/25", "2030/01/25", "ZCS", "BMO SHORT CORP BD INDX ETF", "SPLIT", added, "0.00"],
      ["2030/01/25", "2030/01/25", "", "CASH IN LIEU", "C01", "", inLieu],
    ];
    const small = account("9ZZ1N", "TFSA-N", "CAD", rows("7,000.00", "25", "-750.00", "12", "10.00"));
    for (const [accounts, value] of [[[small], "7000.00"], [[account("9ZZ1D", "Cash-D", "CAD", rows("50,000.00", "100", "-3,000.00", "50", "0.00")), small], "57000.00"]] as const) {
      await cashOnly([], { accounts });
      const r = await calculatePerformance(host);
      expect([new Set(r.values.slice(1)), r.priceProblems]).toEqual([new Set([value]), []]);
    }
  });

  it("names a security that had no price for a while, because returns around it can be off", async () => {
    expect((await calculatePerformance(host)).gaps).toEqual([]);
    const without = (from: string, to: string) => host.priceTable.set("ZCS|CAD", host.priceTable.get("ZCS|CAD")!.filter(([d]) => d < from || d > to));
    without("2030-02-15", "2030-02-20");
    const { gaps } = await calculatePerformance(host);
    expect(gapWarning(gaps)).toEqual([expect.stringMatching(/^Some days have no market price, .*: ZCS \(Canada\) after 2030-02-14, until 2030-02-20$/)]);
    without("2030-01-20", "2030-01-25");
    expect(gapWarning((await calculatePerformance(host)).gaps)).toEqual([expect.stringMatching(/: ZCS \(Canada\) 2 times, last after 2030-02-14, until 2030-02-20$/)]);
  });

  it("compares no month at whose start or end nothing had a price, and names what went without", async () => {
    await cashOnly(BOUGHT("2030"));
    const rows: MonthSpec[] = [["January 2030", "0", "50,000", "0", "50,000", "50,000", "0", "0.00%", "2.00%"], ["February 2030", "50,000", "0", "0", "0", "50,000", "0", "0.00%", "2.00%"]];
    const returns = await parseDocument("p.pdf", await performancePdf(rows, { ytd: "0.00%", begin: "0", end: "50,000.00" }));
    for (const s of returns.sections) if (s.kind === "ror-summary") s.periods.push({ ...s.periods[0]!, label: "1 Month", beginningDate: "2030-01-31" });
    await commitImport(host, await planImport(host, [returns]));
    const all = host.priceTable.get("ZCS|CAD")!;
    const compared = async (from: string, to: string) => {
      host.priceTable = new Map([["ZCS|CAD", all.filter(([d]) => d < from || d > to)]]);
      const r = await calculatePerformance(host);
      return { months: r.months.map((m) => m.own), periods: r.periods.map((p) => p.label), gaps: r.gaps };
    };
    expect(await compared("2030-01-28", "2030-02-10")).toEqual({ months: [null, null], periods: ["YTD"], gaps: [{ security: "ZCS@CA", priceDate: "2030-01-27", until: "2030-02-11" }] });
    // Prices from March show that February gets no more, but its last week is missing.
    all.push(["2030-03-01", 14]);
    expect(await compared("2030-02-20", "2030-02-28")).toMatchObject({ months: ["0.00", null], periods: [] });
    // One day can be a holiday, but not two.
    expect([await compared("2030-02-28", "2030-02-28"), await compared("2030-02-27", "2030-02-28")]).toMatchObject([{ months: ["0.00", "0.00"], periods: ["YTD", "1 Month"] }, { months: ["0.00", null], periods: [] }]);
  });

  it("shows columns that add up to the cent", async () => {
    host.bankOfCanada = DATES.map((d) => [d, "1.3333"]);
    await cashOnly([], { accounts: [account("9ZZ1F", "Cash USD-F", "USD", [
      ["2030/01/02", "2030/01/02", "", "EFT", "ETIN", "", "10,000.01"], ["2030/01/03", "2030/01/04", "XLB", "MATERIALS SEL SEC SPDR", "BUY", "100", "-5,000.00"],
      ["2030/01/10", "2030/01/10", "", "EFT", "EFT", "", "-10.01"], ["2030/02/01", "2030/02/01", "", "CUSTODY FEE Jan/30", "A46", "", "-1.01"], ["2030/02/01", "2030/02/01", "", "CUSTODY GST Jan/30", "GS1", "", "-1.01"],
    ])] });
    const [y] = (await calculatePerformance(host)).years;
    const cents = (...values: string[]) => values.reduce((s, v) => s + Math.round(Number(v) * 100), 0);
    // 13,333.013333 in, 13.346333 out and 2 × 1.346633 in fees.
    expect([y!.cashIn, y!.cashOut, y!.fees.custody, y!.fees.salesTax, y!.feesTotal]).toEqual(["13333.01", "-13.35", "1.35", "1.35", "2.70"]);
    expect(cents(y!.opening, y!.cashIn, y!.cashOut, y!.securities, y!.gain)).toBe(cents(y!.closing));
  });

  it("keeps NDEX's printed return beside the calculated one, once the month is over", async () => {
    const months = async (last: string) => {
      for (const [id, days] of host.priceTable) host.priceTable.set(id, days.filter(([d]) => d <= last));
      return (await calculatePerformance(host)).months;
    };
    expect(await months("2030-02-28")).toMatchObject([{ month: "2030-02", ndex: "1.43", own: expect.any(String), difference: expect.any(String) }]);
    // Part of a month says nothing about NDEX's whole month.
    expect(await months("2030-02-27")).toMatchObject([{ month: "2030-02", ndex: "1.43", own: null, difference: null }]);
  });

  it("compares a month that ended with a holiday once later prices are there", async () => {
    host.rows = []; host.accountRows = []; host.kv.clear();
    await commitImport(host, await planImport(host, [await parseDocument("a.pdf", await activityPdf(activity())),
      await parseDocument("p.pdf", await performancePdf([["January 2030", "0", "70,000", "0", "70,000", "70,700", "700", "1.00%", "2.00%"], ["February 2030", "70,700", "0", "0", "0", "74,235", "3,535", "5.00%", "2.00%"]]))]));
    for (const [id, days] of host.priceTable) host.priceTable.set(id, days.filter(([d]) => d !== "2030-01-31" && d !== "2030-02-28"));
    const compared = async () => (await calculatePerformance(host)).months.map((m) => m.own !== null);
    expect(await compared()).toEqual([true, false]);
    // The reports end in February, but a price from March shows that February will get no more.
    host.priceTable.get("ZCS|CAD")!.push(["2030-03-01", 14]);
    expect(await compared()).toEqual([true, true]);
  });

  it("waits for the rest of a month's transactions, although its prices are there", async () => {
    await cashOnly(BOUGHT("2030"), { end: "February 27, 2030", closingDate: "2030/02/27" });
    await commitImport(host, await planImport(host, [await parseDocument("p.pdf", await performancePdf([["February 2030", "0", "0", "0", "0", "50,000", "0", "0.00%", "2.00%"]]))]));
    expect((await calculatePerformance(host)).months).toMatchObject([{ month: "2030-02", ndex: "0.00", own: null }]);
  });

  it("compares a month that ends on a weekend, whose last price is from Friday", async () => {
    // 28 February 2027 is a Sunday.
    const weekdays = Array.from({ length: 57 }, (_, i) => new Date(Date.UTC(2027, 0, 1 + i))).filter((d) => d.getUTCDay() % 6).map((d) => d.toISOString().slice(0, 10));
    host.priceTable = new Map([["ZCS|CAD", weekdays.map((d) => [d, 14] as const)]]);
    await cashOnly(BOUGHT("2027"), { start: "January 1, 2027", end: "February 28, 2027", openingDate: "2026/12/31", closingDate: "2027/02/28" });
    await commitImport(host, await planImport(host, [await parseDocument("p.pdf", await performancePdf([["February 2027", "50,000", "0", "0", "0", "50,000", "0", "0.00%", "2.00%"]], undefined, 2027))]));
    expect((await calculatePerformance(host)).months).toMatchObject([{ month: "2027-02", own: "0.00", difference: "0.00" }]);
  });

  it("counts a period from the first money, when that came after the period began", async () => {
    await cashOnly([["2030/02/04", "2030/02/04", "", "EFT", "ETIN", "", "50,000.00"], ["2030/02/05", "2030/02/05", "ZCS", "BMO SHORT CORP BD INDX ETF", "BUY", "1,000", "-14,000.00"]]);
    const printed: MonthSpec[] = [["February 2030", "0", "50,000", "0", "50,000", "50,500", "500", "1.00%", "2.00%"]];
    await commitImport(host, await planImport(host, [await parseDocument("p.pdf", await performancePdf(printed, { ytd: "1.00%", begin: "0", end: "50,500.00" }))]));
    expect((await calculatePerformance(host)).periods).toMatchObject([{ label: "YTD", ndexAfterFees: "1.00", ndexBeforeFees: "1.00", methodBeforeFees: "1.00", ownAfterFees: "0.00" }]);
  });

  it("sets NDEX's return for a period beside its own only when both cover the same months", async () => {
    const rows: MonthSpec[] = [["January 2030", "0", "70,000", "0", "70,000", "70,700", "700", "1.00%", "2.00%"], ["February 2030", "70,700", "0", "0", "0", "74,235", "3,535", "5.00%", "2.00%"]];
    const periods = async (madeOn: string, printed = rows) => {
      host.rows = []; host.accountRows = []; host.kv.clear();
      const returns = await parseDocument("p.pdf", await performancePdf(printed, { ytd: "6.20%", begin: "0", end: "74,235.00" }));
      for (const s of returns.sections) { s.header.periodEnd = madeOn; if (s.kind === "ror-summary") s.endingDate = madeOn; }
      await commitImport(host, await planImport(host, [await parseDocument("a.pdf", await activityPdf(activity())), returns]));
      return (await calculatePerformance(host)).periods.map((p) => [p.firstMonth, p.lastMonth, p.ndexAfterFees, p.ndexBeforeFees]);
    };
    expect(await periods("2030-02-28")).toEqual([["2030-01", "2030-02", "6.05", "6.20"]]);
    // A return report without January says nothing about the year. The summary does, whichever report it came with.
    expect(await periods("2030-02-28", rows.slice(1))).toEqual([["2030-01", "2030-02", null, "6.20"]]);
    expect((await calculatePerformance(host)).periods).toMatchObject([{ methodBeforeFees: null, ownAfterFees: expect.any(String), ownBeforeFees: expect.any(String) }]);
    // Made on February 14, its summary counts half of a month that the monthly returns leave out.
    expect(await periods("2030-02-14")).toEqual([]);
    for (const [id, days] of host.priceTable) host.priceTable.set(id, days.filter(([d]) => d <= "2030-02-20"));
    expect(await periods("2030-02-28")).toEqual([]);
  });
});
