/** Works out which NDEX reports to export next. Dates are "YYYY-MM-DD", months "YYYY-MM". */
import { monthName, monthNumber } from "../retirement/months";

export interface SavedReports {
  /** First day covered by imported activity reports, and the last one up to which they show everything, or empty. */
  coveredFrom: string;
  coveredTo: string;
  /** Months with a return printed by NDEX. */
  months: string[];
  /** The last day up to which the newest position report shows everything. */
  positionDate: string | null;
}

export interface ReportNeeded {
  report: "activity" | "position" | "performance";
  /** The activity and return reports start on the same day every time. Null until one is imported: it is the day the accounts were opened. A position report has none. */
  from: string | null;
  to: string;
  have: boolean;
}

export interface MonthlyStatus {
  /** The month the list below is about. */
  month: string;
  /** True when the month has ended and a report is missing. */
  due: boolean;
  /** First day the month's reports are complete. */
  availableFrom: string;
  reports: ReportNeeded[];
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (month: string, day: number) => { const [y, m] = month.split("-").map(Number) as [number, number]; return new Date(Date.UTC(y, m - 1, day)); };
const next = (month: string) => monthName(monthNumber(month) + 1);
export const lastDay = (month: string): string => iso(utc(next(month), 0));

/** NDEX values the last business day, so a report ending on it is complete even if the month runs on. */
export function lastWeekday(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
  return iso(d);
}

const weekdayBefore = (date: string): string => lastWeekday(iso(new Date(Date.parse(date) - 86_400_000)));

/** Whether prices up to the first day also give the value on the second. One weekday without any can be a holiday, but not two. */
export const reaches = (priced: string, date: string): boolean => priced >= weekdayBefore(lastWeekday(date));

/** Today's date where the user is. */
export function localToday(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function monthlyStatus(saved: SavedReports, today: string): MonthlyStatus {
  const reportsFor = (month: string): ReportNeeded[] => {
    // NDEX's "Current Date" is a business day. Nothing is booked on a weekend, so that is enough.
    const to = lastWeekday(lastDay(month));
    return [
      // NDEX can cancel a trade in a later month, under its old date. A report that starts in between lacks the trade, so the import refuses it.
      { report: "activity", from: saved.coveredFrom || null, to, have: saved.coveredTo >= to },
      { report: "position", from: null, to, have: (saved.positionDate ?? "") >= to },
      // Otherwise the return of a month that was skipped would never be asked for.
      { report: "performance", from: saved.coveredFrom || null, to, have: saved.months.includes(month) },
    ];
  };
  const ended = monthName(monthNumber(today.slice(0, 7)) - 1);
  // Nothing is missing from a month before the accounts were opened.
  const missing = saved.coveredFrom <= lastDay(ended) && reportsFor(ended).some((r) => !r.have);
  const month = missing ? ended : next(ended);
  return { month, due: missing, availableFrom: `${next(month)}-01`, reports: reportsFor(month) };
}
