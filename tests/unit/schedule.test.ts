import { describe, expect, it } from "vitest";
import { lastDay, localToday, monthlyStatus, type SavedReports } from "../../src/workflow/schedule";

const upToDate: SavedReports = { coveredFrom: "2029-01-01", coveredTo: "2030-04-30", months: ["2030-03", "2030-04"], positionDate: "2030-04-30" };
const need = (s: SavedReports, today: string) => {
  const r = monthlyStatus(s, today);
  return [r.month, r.due, ...r.reports.filter((x) => !x.have).map((x) => x.report)];
};

describe("which reports are due", () => {
  it("asks for nothing until the month has ended", () => {
    expect(monthlyStatus(upToDate, "2030-05-31")).toMatchObject({ month: "2030-05", due: false, availableFrom: "2030-06-01" });
    expect(monthlyStatus(upToDate, "2030-06-01")).toMatchObject({ month: "2030-05", due: true });
  });
  it("gives the exact dates to export, from the first day every time, because NDEX can still change old trades", () => {
    expect(monthlyStatus(upToDate, "2030-06-03").reports).toEqual([
      { report: "activity", from: "2029-01-01", to: "2030-05-31", have: false },
      { report: "position", from: null, to: "2030-05-31", have: false },
      { report: "performance", from: "2029-01-01", to: "2030-05-31", have: false },
    ]);
  });
  it("names no first day while no activity report was imported, because only a full history can be imported", () => {
    expect(monthlyStatus({ coveredFrom: "", coveredTo: "", months: ["2030-05"], positionDate: null }, "2030-06-03").reports[0]).toMatchObject({ from: null, to: "2030-05-31", have: false });
  });
  it("asks for nothing from before the accounts were opened", () => {
    const opened = { coveredFrom: "2030-05-15", coveredTo: "2030-05-20", months: [], positionDate: null };
    expect(monthlyStatus(opened, "2030-05-21")).toMatchObject({ month: "2030-05", due: false, availableFrom: "2030-06-01" });
    expect(monthlyStatus(opened, "2030-06-02").reports[0]).toEqual({ report: "activity", from: "2030-05-15", to: "2030-05-31", have: false });
  });
  it("covers every skipped month in one export, across a year end", () => {
    const r = monthlyStatus({ coveredFrom: "2029-01-01", coveredTo: "2029-10-31", months: ["2029-10"], positionDate: null }, "2030-02-10");
    expect(r).toMatchObject({ month: "2030-01", due: true });
    expect(r.reports[0]).toMatchObject({ from: "2029-01-01", to: "2030-01-31" });
  });
  it("lists only what is missing", () => {
    expect(need({ ...upToDate, coveredTo: "2030-05-31", months: ["2030-05"] }, "2030-06-10")).toEqual(["2030-05", true, "position"]);
    expect(need({ ...upToDate, coveredTo: "2030-05-31", positionDate: "2030-05-31" }, "2030-06-10")).toEqual(["2030-05", true, "performance"]);
  });
  it("accepts reports that stop on the last weekday of the month", () => {
    // 30 June 2030 is a Sunday.
    expect(need({ ...upToDate, coveredTo: "2030-06-28", months: ["2030-06"], positionDate: "2030-06-28" }, "2030-07-02").slice(0, 2)).toEqual(["2030-07", false]);
    expect(need({ ...upToDate, coveredTo: "2030-06-27", months: ["2030-06"], positionDate: "2030-06-28" }, "2030-07-02")).toEqual(["2030-06", true, "activity"]);
  });
  it("knows the length of a month, and today's date here rather than in Greenwich", () => {
    expect([lastDay("2028-02"), lastDay("2030-02"), lastDay("2030-12")]).toEqual(["2028-02-29", "2030-02-28", "2030-12-31"]);
    const evening = new Date(2030, 4, 31, 23, 30);
    expect(localToday(evening)).toBe("2030-05-31");
  });
});
