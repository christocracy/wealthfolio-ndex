import { expect, it } from "vitest";
import type { ActivityReport, PerformanceReport, RorSummary } from "../../src/ingestion/types";
import { compareReturns, compound, monthlyFees } from "../../src/reconciliation/performance";

it("links returns by multiplication", () => {
  expect(compound(["10", "-10"]).toFixed(2)).toBe("-1.00");
});

it("keeps NDEX's two returns apart and estimates the effect of fees separately", () => {
  const row = (tradeDate: string, code: string, amount: string, description = "") =>
    ({ tradeDate, code, amount, description }) as never;
  const activity = {
    header: { periodStart: "2030-01-01", periodEnd: "2030-01-31" },
    accounts: [
      { currency: "CAD", rows: [row("2030-01-05", "E70", "-900.00"), row("2030-01-05", "EFT", "-5000.00")] },
      { currency: "USD", rows: [row("2030-01-02", "FX", "1", "CAD/USD X @ 1.25"), row("2030-01-05", "A46", "-80.00")] },
    ],
  } as unknown as ActivityReport;
  expect(monthlyFees(activity)).toEqual([{ period: "2030-01", fees: "1000" }]);
  const monthly = { months: [{ period: "2030-01", beginningValue: "100000", returnPct: "2.00" }] } as PerformanceReport;
  const summary = {
    endingDate: "2030-01-31",
    periods: [
      { label: "YTD", beginningDate: "2029-12-31", returnPct: "3.10" },
      // The return report starts later than this period.
      { label: "3 Months", beginningDate: "2029-10-31", returnPct: "4.00" },
      { label: "Inception", beginningDate: "2020-12-31", returnPct: "5.00" },
    ],
  } as unknown as RorSummary;
  expect(compareReturns(monthly, summary, activity)).toEqual([{
    label: "YTD", firstMonth: "2030-01", lastMonth: "2030-01",
    summaryPct: "3.10", linkedMonthlyPct: "2.00", linkedBeforeFeesPct: "3.00",
  }]);
  // Fees cannot be a share of a month that opened at zero.
  const opened = { months: [{ ...monthly.months[0]!, beginningValue: "0" }] } as PerformanceReport;
  expect(compareReturns(opened, summary, activity)[0]!.linkedBeforeFeesPct).toBeNull();
  // Fees from before or after the activity report are not known.
  for (const header of [{ periodStart: "2030-01-15", periodEnd: "2030-01-31" }, { periodStart: "2030-01-01", periodEnd: "2030-01-15" }])
    expect(compareReturns(monthly, summary, { ...activity, header } as ActivityReport)[0]!.linkedBeforeFeesPct).toBeNull();
});
