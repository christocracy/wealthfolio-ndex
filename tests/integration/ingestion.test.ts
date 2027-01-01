import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { parseDocument, parsePages } from "../../src/ingestion/parse-document";
import { readPdfText } from "../../src/ingestion/pdf-text";
import { right } from "../../src/ingestion/layout";
import { planImport } from "../../src/persistence/import-service";
import type { ActivityReport, PageText, PerformanceReport, PositionReport, RealizedGainsReport, RorSummary, TextItem, UnrealizedGainsReport } from "../../src/ingestion/types";
import { FakeHost } from "../support/fake-host";
import { activityPdf, onePdf, otherPdf, performancePdf, positionPdf, realizedPdf, unrealizedPdf, type MonthSpec } from "../support/ndex-pdf";
import { activity, holdings, positions, sales } from "../support/scenario";

/** The items on the line of a page that has this text. */
const lineWith = (page: PageText, text: string): TextItem[] => {
  const { y } = page.items.find((i) => i.text === text)!;
  return page.items.filter((i) => Math.abs(i.y - y) < 2);
};
const without = (page: PageText, gone: TextItem[]) => { page.items = page.items.filter((i) => !gone.includes(i)); };

describe("activity report", () => {
  it("reads every row of every account from a PDF", async () => {
    const spec = activity();
    const doc = await parseDocument("a.pdf", await activityPdf(spec));
    expect(doc.diagnostics).toEqual([]);
    const report = doc.sections[0] as ActivityReport;
    expect(report.header).toMatchObject({ periodStart: "2030-01-01", periodEnd: "2030-02-28", createdOn: expect.stringMatching(/^2030-03-01T00:\d\d:\d\d$/) });
    expect(report.declaredPageCount).toBe(doc.pageCount);
    expect(doc.pageCount).toBeGreaterThan(1);
    expect(report.accounts.map((a) => a.rows.length)).toEqual(spec.accounts.map((a) => a.rows.length));
    expect(report.accounts[0]!.rows[3]).toMatchObject({
      tradeDate: "2030-01-03", settlementDate: "2030-01-04", symbol: "ZCS", code: "BUY", quantity: "1000", amount: "-14003.50",
    });
  });

  it("joins descriptions that wrap above and below their row", async () => {
    const report = (await parseDocument("a.pdf", await activityPdf(activity()))).sections[0] as ActivityReport;
    const rows = report.accounts.flatMap((a) => a.rows);
    expect(rows.find((r) => r.code === "CXLBUY")!.description)
      .toBe("BMO SHORT CORP BD INDX ETF - DAP/RAP TRANSACTION CANCELLATION OF JAN 20,20 UNMATCHED CANCEL");
    expect(rows.find((r) => r.symbol === "VCIT")!.description)
      .toBe("VANGUARD INTM CORP BD ETF - @CCC111 CONV TO CAD @40.00 %US PR UNSOLICITED");
  });

  it("tells a bond's CUSIP from the name that it runs into", async () => {
    const { pages } = await readPdfText(await activityPdf(activity()));
    const [ticker, name] = lineWith(pages[0]!, "BMO SHORT CORP BD INDX ETF - @AAA112 UNSOLICITED").filter((i) => i.x > 180 && i.x < 230) as [TextItem, TextItem];
    Object.assign(ticker, { text: `WMCXWABM5 ${name.text}`, width: right(name) - ticker.x });
    without(pages[0]!, [name]);
    const { sections, diagnostics } = parsePages(pages);
    expect(diagnostics).toEqual([]);
    expect((sections[0] as ActivityReport).accounts[0]!.rows[3]).toMatchObject({ symbol: "WMCXWABM5", description: "BMO SHORT CORP BD INDX ETF - @AAA112 UNSOLICITED", quantity: "1000" });
  });

  it("reports text it does not understand", async () => {
    const { pages } = await readPdfText(await activityPdf(activity()));
    pages[0]!.items.push({ x: 300, y: 45, width: 60, text: "Something new" });
    expect(parsePages(pages).diagnostics).toMatchObject([{ severity: "error", code: "UNPARSED_TEXT", page: 1 }]);
  });

  it("refuses a value that lines up with no column", async () => {
    const { pages } = await readPdfText(await activityPdf(activity()));
    const amount = pages[0]!.items.find((i) => i.text === "50,000.00")!;
    amount.x -= 30;
    expect(() => parsePages(pages)).toThrow(/does not line up/);
  });

  describe("when NDEX leaves the headings out on a page", () => {
    const COLUMNS = ["Symbol,", "Description", "Activity", "Quantity", "Total"];
    const HEADINGS = [...COLUMNS, "Account", "Trade", "Settlement", "CUSIP", "Id", "Date", "Type", "Amount", "or code"];
    const rows = (pages: PageText[]) => (parsePages(pages).sections[0] as ActivityReport).accounts.flatMap((a) => a.rows);
    const drop = (page: PageText, texts: string[]) => { page.items = page.items.filter((i) => !texts.includes(i.text)); };
    /** An account with enough activities for three pages. */
    const pages = async () => {
      const spec = activity();
      const [first] = spec.accounts;
      const fee = first!.rows.find((r) => !r[2])!;
      first!.rows.push(...Array.from({ length: 60 }, () => fee));
      const { pages } = await readPdfText(await activityPdf(spec));
      expect(pages[1]!.items.some((i) => i.text.startsWith("Account: "))).toBe(false);
      return pages;
    };

    it("goes by the page before, while the account continues", async () => {
      const whole = rows(await pages());
      const bare = await pages();
      drop(bare[1]!, HEADINGS.filter((h) => h !== "or code")); // NDEX leaves this scrap on the first such page.
      drop(bare[2]!, HEADINGS);
      expect(rows(bare)).toEqual(whole);
    });

    it("still refuses figures that line up with no column", async () => {
      const bare = await pages();
      drop(bare[1]!, HEADINGS);
      for (const i of bare[1]!.items) if (i.y < 445 && i.x > 600) i.x -= 20;
      expect(() => rows(bare)).toThrow(/does not line up with any column/);
    });

    it("does not guess when only some are missing, or on the first page", async () => {
      for (const gone of COLUMNS) {
        const some = await pages();
        drop(some[1]!, [gone]);
        expect(() => rows(some)).toThrow(`Column heading "${gone}" not found`);
      }
      const first = await pages();
      drop(first[0]!, HEADINGS);
      expect(() => rows(first)).toThrow(/Column heading "Symbol," not found/);
    });
  });

  it("notices missing pages", async () => {
    const { pages } = await readPdfText(await activityPdf(activity()));
    pages[0]!.items.find((i) => /^1\/\d$/.test(i.text))!.text = "1/9";
    expect(parsePages(pages).diagnostics.map((d) => d.code)).toContain("PAGE_COUNT_MISMATCH");
  });
});

describe("performance report", () => {
  it("reads months, benchmarks and the summary, and keeps a blank benchmark blank", async () => {
    const bytes = await performancePdf([
      ["January 2030", "0", "100,000", "-500", "99,500", "100,495", "995", "1.00%", "2.00%"],
      ["February 2030", "100,495", "0", "0", "0", "98,485", "-2,010", "-2.00%", "-1.50%"],
    ], { ytd: "-0.90%", begin: "0", end: "98,485" });
    const doc = await parseDocument("p.pdf", bytes);
    const [summary, monthly] = doc.sections as [RorSummary, PerformanceReport];
    expect(doc.diagnostics.map((d) => d.code)).toEqual(["BENCHMARK_BLANK"]);
    expect(summary).toMatchObject({ endingDate: "2030-02-28", periods: [{ label: "YTD", returnPct: "-0.90" }] });
    expect(monthly.header.currency).toBe("CAD");
    expect(monthly.months[1]).toMatchObject({
      period: "2030-02", beginningValue: "100495", endingValue: "98485", change: "-2010", returnPct: "-2.00",
      benchmarks: [{ id: "CASH IDX", name: "Sample Cash Rate", returnPct: null }, { id: "SPX", name: "Sample Equity Index", returnPct: "-1.50" }],
    });
  });
});

it("reads monthly returns that take a second page, once the table fills the first, and notices when one of the two is missing", async () => {
  const months = Array.from({ length: 6 }, (_, i): MonthSpec => [`${["January", "February", "March", "April", "May", "June"][i]} 2030`, "100.00", "0.00", "0.00", "0.00", "101.00", "1.00", "1.00%", "0.50%"]);
  const [whole] = (await readPdfText(await performancePdf(months))).pages;
  const read = (pages: PageText[]) => {
    const { sections: [report], diagnostics } = parsePages(pages);
    return { months: (report as PerformanceReport).months.map(({ page, ...m }) => m), notes: (report as PerformanceReport).notes, errors: diagnostics.filter((d) => d.severity === "error") };
  };
  const expected = read([whole!]);
  expect([expected.months[5]!.benchmarks, expected.errors]).toMatchObject([[{ name: "Sample Cash Rate" }, { name: "Sample Equity Index" }], []]);
  // How NDEX prints such a page is not known yet. The headings can come again above the notes, or not. Above months they always do.
  const [headings, title] = [455, 500];
  const footer = (text: string) => ({ ...whole!.items.find((i) => i.text === "1/1")!, text });
  const split = (cut: number, from: number) => [
    { pageNumber: 1, items: [...whole!.items.filter((i) => i.y > cut), footer("1/2")] },
    { pageNumber: 2, items: [...whole!.items.filter((i) => i.y > from || (i.y <= cut && i.y > 30)), footer("2/2")] },
  ];
  for (const [cut, from] of [[400, headings], [118, headings], [118, title], [106, headings], [106, title], [90, headings], [90, title]] as const) expect(read(split(cut, from))).toEqual(expected);
  for (const page of split(400, headings)) expect(read([page]).errors).toMatchObject([{ code: "PAGE_COUNT_MISMATCH", message: "The report says it has 2 pages, not 1" }]);
});

describe("position report", () => {
  it("keeps subtotals and cash apart from positions", async () => {
    const doc = await parseDocument("h.pdf", await positionPdf("February 28, 2030", "1.4000", positions()));
    expect(doc.diagnostics).toEqual([]);
    const report = doc.sections[0] as PositionReport;
    expect(report.positions).toHaveLength(6);
    expect(report.cash.map((c) => c.currency)).toEqual(["CAD", "USD"]);
    expect(report.subtotals.map((s) => s.classification)).toEqual(["Cash Balance", "Bonds", "Stocks"]);
    expect(report.exchangeRates).toEqual([{ from: "USD", to: "CAD", rate: "1.4000" }]);
    expect(report.positions[0]).toMatchObject({ classification: "Bonds", symbol: "CLF", priceCurrency: "CAD", yieldPct: "4.10" });
    expect(report.positions[3]).toMatchObject({ classification: "Stocks", symbol: "CLF", priceCurrency: "USD", averageCostCurrency: "USD", yieldPct: null });
  });

  it("reads cash that is owed, and a security that NDEX lists by a code of digits", async () => {
    const lines = positions().map((l) => (l.kind === "cash" ? { ...l, weight: "-0.1%" } : l.symbol === "XLB" ? { ...l, symbol: "683234123" } : l));
    const { sections, diagnostics } = await parseDocument("p.pdf", await positionPdf("February 28, 2030", "1.4000", lines));
    expect(diagnostics).toEqual([]);
    const report = sections[0] as PositionReport;
    expect(report.cash.map((c) => c.weightPct)).toEqual(["-0.1", "-0.1"]);
    expect(report.positions.map((p) => p.symbol)).toContain("683234123");
  });

  it("does not add up to its total when some of it is missing, or in the file twice", async () => {
    const { pages } = await readPdfText(await positionPdf("February 28, 2030", "1.4000", positions()));
    const row = lineWith(pages[0]!, "VCIT");
    const codes = () => parsePages(pages).diagnostics.map((d) => [d.severity, d.code]);
    without(pages[0]!, row);
    expect(codes()).toEqual([["error", "TOTAL_MISMATCH"]]);
    expect(parsePages(pages).diagnostics[0]!.message).toMatch(/^The lines of the position report add up to [\d.]+, but its total is [\d.]+\. A page may be missing, or in the file twice$/);
    pages[0]!.items.push(...row);
    expect(codes()).toEqual([]);
    // Lower on the page, where the space is free.
    pages[0]!.items.push(...row.map((i) => ({ ...i, y: i.y - 120 })));
    expect(codes()).toEqual([["error", "TOTAL_MISMATCH"]]);
  });
});

it("takes the time from inside the PDF only when that was made on the day NDEX printed", async () => {
  const madeOn = async (day: number) => {
    const pdf = await PDFDocument.load(await activityPdf(activity()), { updateMetadata: false });
    pdf.setCreationDate(new Date(Date.UTC(2030, 2, day, 9, 30)));
    return (await parseDocument("a.pdf", await pdf.save())).sections[0]!.header.createdOn;
  };
  expect([await madeOn(1), await madeOn(5)]).toEqual(["2030-03-01T09:30:00", "2030-03-01"]);
});

it("skips pages that hold only the title", async () => {
  for (const pdf of [activityPdf(activity()), positionPdf("February 28, 2030", "1.4000", positions()), realizedPdf(sales())]) {
    const { pages } = await readPdfText(await pdf);
    const expected = parsePages(pages);
    const numbered = (p: PageText, n: number): PageText => ({ pageNumber: n, items: p.items.map((i) => (/^\d+\/\d+$/.test(i.text) ? { ...i, text: `${n}/${pages.length + 1}` } : i)) });
    const last = pages.at(-1)!;
    const blank = { ...last, items: last.items.filter((i) => i.y > 500 || i.y < 30) };
    const { sections, diagnostics } = parsePages([...pages, blank].map((p, i) => numbered(p, i + 1)));
    const counted = { pageCount: 0, declaredPageCount: 0 };
    expect([sections.map((s) => ({ ...s, ...counted })), diagnostics]).toEqual([expected.sections.map((s) => ({ ...s, ...counted })), expected.diagnostics]);
  }
});

it("says what is wrong with a file that it cannot open", async () => {
  const read = (text: string) => parseDocument("a.pdf", new TextEncoder().encode(text));
  await expect(read("Account,Date,Amount\n9ZZ1D,2030-01-02,100.00")).rejects.toThrow("This is not a PDF, or it is damaged");
  const secret = `/Filter/Standard/V 1/R 2/P -4/O<${"11".repeat(32)}>/U<${"22".repeat(32)}>`;
  await expect(read(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\n3 0 obj<<${secret}>>endobj\ntrailer<</Root 1 0 R/Encrypt 3 0 R/ID[<00><00>]>>\n%%EOF`))
    .rejects.toThrow("This PDF has a password");
});

it("refuses a PDF that is not an NDEX report", async () => {
  const { PDFDocument } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.addPage().drawText("Hydro bill");
  await expect(parseDocument("x.pdf", await doc.save())).rejects.toThrow("This file is not an NDEX report");
});

describe("gains reports", () => {
  const read = async (bytes: Uint8Array) => parsePages((await readPdfText(bytes)).pages);

  it("reads every sale, over several pages, with names that wrap and accounts that are closed", async () => {
    const accounts = [...sales(), { id: "9ZZ1F", label: "Cash USD-F", currency: "USD" as const, closed: true, lines: [["2030/02/05", "MATERIALS SEL SEC SPDR", "-1,250", "56,250.00", "9.95", "50,000.00"]] as never }];
    const { sections, diagnostics, unused } = await read(await realizedPdf(accounts, undefined, 1));
    const report = sections[0] as RealizedGainsReport;
    expect([sections.length, diagnostics, unused]).toEqual([1, [], []]);
    expect(report.header).toMatchObject({ periodStart: "2030-01-01", periodEnd: "2030-02-28", createdOn: "2030-03-01", currency: "CAD", householdId: "9ZZ-100" });
    expect(report.sales).toEqual([
      { accountId: "9ZZ1D", settlementDate: "2030-01-04", description: "ISHARES 1-5Y LAD GOV BD", quantity: "-40", bookValue: "666.67", gain: "53.33", currency: "CAD", page: 1 },
      { accountId: "9ZZ1D", settlementDate: "2030-01-21", description: "BMO SHORT CORP BD INDX ETF", quantity: "-50", bookValue: "700.18", gain: "-0.18", currency: "CAD", page: 2 },
      { accountId: "9ZZ1F", settlementDate: "2030-02-05", description: "MATERIALS SEL SEC SPDR", quantity: "-1250", bookValue: "50000.00", gain: "6240.05", currency: "USD", page: 3 },
    ].map((s) => expect.objectContaining(s)));
  });

  it("reads what every account holds", async () => {
    const report = (await read(await unrealizedPdf(holdings()))).sections[0] as UnrealizedGainsReport;
    expect(report.header).toMatchObject({ periodStart: null, periodEnd: "2030-02-28", currency: "CAD" });
    expect(report.holdings.map((h) => [h.accountId, h.symbol, h.description, h.quantity, h.bookValue, h.marketValue, h.currency])).toEqual([
      ["9ZZ1D", "CLF", "ISHARES 1-5Y LAD GOV BD", "60", "1000.00", "1080.00", "CAD"], ["9ZZ1D", "ZCS", "BMO SHORT CORP BD INDX ETF", "950", "13303.32", "13300.00", "CAD"],
      ["9ZZ1F", "CLF", "CLEVELAND-CLIFFS INC", "10", "714.29", "750.00", "USD"], ["9ZZ1F", "XLB", "STATE ST MTL SLCT SCT ETF", "60", "2700.00", "3000.00", "USD"],
      ["9ZZ1F", "EWL", "ISHARES MSCI SWISS ETF", "20", "1000.00", "900.00", "USD"], ["9ZZ1M", "VCIT", "VANGUARD INTM CORP BD ETF", "10", "1155.00", "1148.00", "CAD"],
    ]);
  });

  it("reads a sale whose type is so long that it runs into the name", async () => {
    const { pages } = await readPdfText(await realizedPdf(sales()));
    const [type, name] = lineWith(pages[0]!, "BMO SHORT CORP BD").filter((i) => i.x > 80 && i.x < 130) as [TextItem, TextItem];
    Object.assign(type, { text: `CXLSELL ${name.text}`, width: right(name) - type.x });
    without(pages[0]!, [name]);
    const { sections, diagnostics } = parsePages(pages);
    expect([diagnostics, (sections[0] as RealizedGainsReport).sales.map((s) => s.description)]).toEqual([[], ["ISHARES 1-5Y LAD GOV BD", "BMO SHORT CORP BD INDX ETF"]]);
  });

  it("reads units that are owed, and does not mind a word where a figure that it does not need should be", async () => {
    const { pages } = await readPdfText(await unrealizedPdf(holdings()));
    const [page] = pages as [PageText];
    lineWith(page, "XLB").find((i) => i.text === "1.0 %")!.text = "-1.0 %";
    page.items.find((i) => i.text === "45.0000")!.text = "N/A";
    // The total of an account can be below zero too.
    page.items.filter((i) => i.text === "100.0 %")[1]!.text = "-100.0 %";
    const { sections, diagnostics } = parsePages(pages);
    expect([diagnostics, (sections[0] as UnrealizedGainsReport).holdings.map((h) => h.symbol)]).toEqual([[], ["CLF", "ZCS", "CLF", "XLB", "EWL", "VCIT"]]);
  });

  it.each([
    ["an account without a total", (page: PageText) => without(page, lineWith(page, "14,380.00")), /^.*Account 9ZZ1D has no total/],
    ["another market value", (page: PageText) => { page.items.find((i) => i.text === "1,148.00")!.text = "1,184.00"; }, /The rows of account 9ZZ1M do not add up to its total/],
    ["a security without its ticker", (page: PageText) => without(page, lineWith(page, "XLB").filter((i) => i.text === "XLB")), /is not complete/],
    ["amounts in two currencies", (page: PageText) => without(page, lineWith(page, "XLB").filter((i) => i.text === "USD").slice(1, 2)), /is not complete/],
  ])("leaves out a list of what is held with %s", async (_, change, message) => {
    const { pages } = await readPdfText(await unrealizedPdf(holdings()));
    change(pages[0]!);
    expect(parsePages(pages)).toMatchObject({ sections: [], diagnostics: [{ severity: "warning", code: "UNREADABLE_REPORT", message: expect.stringMatching(message) }] });
  });

  it.each([
    ["rows that do not add up", "666.67", "600.67", /The rows of account 9ZZ1D do not add up to its total \(page 4\)/],
    ["a figure in no column", "666.67", "66667 CAD", /is not complete \(page 4\)/],
    ["a line it does not know", "Total for", "Sum of", /was not recognized \(page 4\)/],
    ["another number of pages", "1/1", "1/2", /says it has 2 pages, not 1/],
    ["no total at the end", "Household", "", /ends before its last total/],
    ["another heading", "Value", "Worth", /Column heading "Value" not found \(page 4\)/],
  ])("leaves out one with %s, and says so, because no import needs it", async (_, text, instead, message) => {
    const { pages } = await readPdfText(await onePdf(await activityPdf(activity()), await realizedPdf(sales())));
    const last = pages.at(-1)!;
    const item = last.items.find((i) => i.text === text)!;
    if (instead) item.text = instead;
    else last.items = last.items.filter((i) => i !== item);
    const { sections, diagnostics, unused } = parsePages(pages);
    expect([sections.map((s) => s.kind), unused]).toEqual([["activity"], [{ title: "Household Realized Gain and Loss Report (Realized G/L)", firstPage: pages.length, lastPage: pages.length }]]);
    expect(diagnostics).toEqual([{ severity: "warning", code: "UNREADABLE_REPORT", message: expect.stringMatching(message) }]);
  });
});

describe("one PDF with several reports", () => {
  const months: Parameters<typeof performancePdf>[0] = [["January 2030", "0", "100", "0", "100", "101", "1", "1.00%", "2.00%"]];
  const all = async () => [await activityPdf(activity()), await positionPdf("February 28, 2030", "1.4000", positions()), await performancePdf(months, { ytd: "1.00%", begin: "0", end: "101" }), await realizedPdf(sales()), await unrealizedPdf(holdings())];
  /** Without what depends on where a report is in the file, and when it was printed. */
  const content = (value: unknown) => JSON.parse(JSON.stringify(value, (key, v) => (key === "page" || key === "createdOn" ? undefined : v)));

  it("gives the same as one PDF for each, in any order, and names the reports it cannot use", async () => {
    const files = await all();
    const apart = (await Promise.all(files.map((f) => parseDocument("a.pdf", f)))).map((d) => content(d.sections));
    const [fees, returns] = [await otherPdf(), await otherPdf("Cascading Returns with ROR", 2, false)];
    for (const order of [[0, 1, 2, 3, 4], [4, 3, 2, 1, 0]]) {
      const doc = await parseDocument("all.pdf", await onePdf(fees, ...order.map((i) => files[i]!), returns));
      expect(content(doc.sections)).toEqual(order.flatMap((i) => apart[i]));
      expect(doc.diagnostics.filter((d) => d.severity !== "info")).toEqual([]);
      expect(doc.unused).toEqual([
        { title: "Charges and Compensation Report", firstPage: 1, lastPage: 3 }, { title: "Cascading Returns with ROR", firstPage: doc.pageCount - 1, lastPage: doc.pageCount },
      ]);
    }
  });

  it("keeps two reports of one kind apart", async () => {
    const [january, february] = [realizedPdf(sales(), "From January 1, 2030 to January 31, 2030"), realizedPdf(sales(), "From February 1, 2030 to February 28, 2030")];
    const doc = await parseDocument("a.pdf", await onePdf(await january, await february, await february));
    expect(doc.sections.map((s) => [s.kind, s.header.periodEnd])).toEqual([["realized-gains", "2030-01-31"], ["realized-gains", "2030-02-28"], ["realized-gains", "2030-02-28"]]);
  });

  it("tells two reports without page numbers apart by their totals", async () => {
    const [once, twice] = [await unrealizedPdf(holdings()), await onePdf(await unrealizedPdf(holdings()), await unrealizedPdf(holdings()))];
    const [one, two] = [(await parseDocument("a.pdf", once)).sections, await parseDocument("a.pdf", twice)];
    expect([content(two.sections), two.diagnostics]).toEqual([[...content(one), ...content(one)], []]);
  });

  it("tells other reports without page numbers apart by their titles and periods", async () => {
    const [fees, returns] = [await otherPdf(undefined, 1), await otherPdf("Cascading Returns with ROR", 1)];
    const { pages } = await readPdfText(await onePdf(fees, returns, returns, await unrealizedPdf(holdings())));
    for (const page of pages) page.items = page.items.filter((i) => i.y > 40);
    pages[2]!.items.find((i) => i.text.startsWith("From "))!.text = "From January 1, 2030 to January 31, 2030";
    const { sections, unused, diagnostics } = parsePages(pages);
    expect([sections.map((s) => s.kind), unused.map((u) => [u.firstPage, u.lastPage]), diagnostics]).toEqual([["unrealized-gains"], [[1, 1], [2, 2], [3, 3]], []]);
  });

  it("does not put pages from two exports together", async () => {
    // Of the report to January only its first page is there, and of the one to February all but that.
    const [january, february] = await Promise.all(["January 31, 2030", "February 28, 2030"].map(async (end) => (await readPdfText(await activityPdf(activity({ end })))).pages));
    const { sections, diagnostics } = parsePages([january![0]!, ...february!.slice(1)]);
    expect([sections.map((s) => s.header.periodEnd), diagnostics.map((d) => d.code)]).toEqual([["2030-01-31", "2030-02-28"], ["PAGE_COUNT_MISMATCH", "PAGE_COUNT_MISMATCH"]]);
  });

  it("takes one Client Activity Report at a time", async () => {
    const [report] = await all();
    const doc = await parseDocument("a.pdf", await onePdf(report!, report!));
    expect((await planImport(new FakeHost(), [doc])).blockers).toEqual(["Import one Client Activity Report at a time"]);
  });

  it("knows a report by its date too, when it does not name the household", async () => {
    const { pages } = await readPdfText(await otherPdf());
    pages[0]!.items.find((i) => i.text.startsWith("FOR: "))!.text = "FOR: ALL ACCOUNTS";
    expect(parsePages(pages).unused).toEqual([{ title: "Charges and Compensation Report", firstPage: 1, lastPage: 3 }]);
  });

  it("counts a report once that comes twice, in one file or in two", async () => {
    const [report, held, returns] = (await all()) as [Uint8Array, Uint8Array, Uint8Array];
    const twice = await Promise.all([[await onePdf(report, held, returns, held, returns)], [await onePdf(report, held), await onePdf(returns, returns, held)]].map((files) => Promise.all(files.map((f) => parseDocument("a.pdf", f)))));
    for (const documents of twice) {
      const plan = await planImport(new FakeHost(), documents);
      expect([plan.blockers, plan.snapshots.map((s) => s.kind).sort()]).toEqual([[], ["performance", "position", "ror-summary"]]);
    }
    const other = await parseDocument("b.pdf", await positionPdf("February 28, 2030", "1.5000", positions()));
    expect((await planImport(new FakeHost(), [...twice[0]!, other])).blockers).toEqual([expect.stringContaining("A report has a problem listed below")]);
  });

  it("goes by the position report from the last day of the activity report, wherever it is", async () => {
    const [report, held] = (await all()) as [Uint8Array, Uint8Array];
    const older = await positionPdf("January 31, 2030", "1.4000", positions());
    for (const files of [[report, older, held], [held, report, older]]) {
      const { reconciliation, snapshots } = await planImport(new FakeHost(), [await parseDocument("a.pdf", await onePdf(...files))]);
      expect([reconciliation!.skipped, reconciliation!.ok, snapshots.map((s) => s.header.periodEnd).sort()]).toEqual([[], true, ["2030-01-31", "2030-02-28"]]);
    }
  });

  it("does not take another report for one that it knows, because the title begins the same", async () => {
    const doc = await parseDocument("a.pdf", await onePdf(await otherPdf("Client Activity Report by Security"), await activityPdf(activity())));
    expect([doc.unused, doc.sections.map((s) => s.kind)]).toEqual([[{ title: "Client Activity Report by Security", firstPage: 1, lastPage: 3 }], ["activity"]]);
  });

  it("can hold only reports that it cannot use", async () => {
    expect(await parseDocument("a.pdf", await otherPdf())).toMatchObject({ sections: [], diagnostics: [], unused: [{ firstPage: 1, lastPage: 3 }] });
  });

  it("names a page that is not from NDEX, such as a cover, or that has no text, and goes on without it", async () => {
    const foreign = await PDFDocument.create();
    foreign.addPage().drawText("Hydro bill");
    foreign.addPage();
    const files = await all();
    const doc = await parseDocument("a.pdf", await onePdf(files[1]!, await foreign.save(), files[4]!));
    expect(doc.sections.map((s) => s.kind)).toEqual(["position", "unrealized-gains"]);
    expect(doc.diagnostics.map((d) => [d.severity, d.page, d.message])).toEqual([["warning", 2, "This page is not from an NDEX report, so it is left out"], ["warning", 3, "This page has no selectable text, so it is left out"]]);
  });

  it("names the report that cannot be read, when an import would need it", async () => {
    const { pages } = await readPdfText(await onePdf(await activityPdf(activity()), await positionPdf("February 28, 2030", "1.4000", positions())));
    pages.at(-1)!.items.find((i) => i.text === "Quantity")!.text = "Units";
    expect(() => parsePages(pages)).toThrow(/^The Household Classified Position Report \(Position\) could not be read: Column heading "Quantity" not found \(page \d\)$/);
  });

  it("notices that a page is missing in the middle of a report", async () => {
    const { pages } = await readPdfText(await onePdf(await activityPdf(activity()), await otherPdf()));
    expect(pages.length).toBeGreaterThan(5);
    pages.splice(1, 1);
    const { sections, diagnostics } = parsePages(pages);
    expect([sections.length, diagnostics.map((d) => d.code)]).toEqual([1, ["PAGE_COUNT_MISMATCH"]]);
  });
});
