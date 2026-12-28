import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { parseDocument, parsePages } from "../../src/ingestion/parse-document";
import { readPdfText } from "../../src/ingestion/pdf-text";
import type { ActivityReport, PerformanceReport, PositionReport, RorSummary } from "../../src/ingestion/types";
import { activityPdf, performancePdf, positionPdf } from "../support/ndex-pdf";
import { activity, positions } from "../support/scenario";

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
});

it("takes the time from inside the PDF only when that was made on the day NDEX printed", async () => {
  const madeOn = async (day: number) => {
    const pdf = await PDFDocument.load(await activityPdf(activity()), { updateMetadata: false });
    pdf.setCreationDate(new Date(Date.UTC(2030, 2, day, 9, 30)));
    return (await parseDocument("a.pdf", await pdf.save())).sections[0]!.header.createdOn;
  };
  expect([await madeOn(1), await madeOn(5)]).toEqual(["2030-03-01T09:30:00", "2030-03-01"]);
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
  await expect(parseDocument("x.pdf", await doc.save())).rejects.toThrow(/not a supported NDEX report/);
});
