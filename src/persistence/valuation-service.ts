import type { AccountValuation, ActivityDetails, Quote } from "@wealthfolio/addon-sdk";
import type { ExchangeRatesAPI, NetworkAPI, PortfolioAPI, QuotesAPI } from "@wealthfolio/addon-sdk/host-api";
import Decimal from "decimal.js";
import type { MonthlyPerformanceRow, PositionReport, RorSummary } from "../ingestion/types";
import { securityKey, type Flow } from "../normalization/types";
import type { PerformanceActivity, PerformanceInput } from "../performance/daily";
import { ratesUrl, readRates } from "../valuation/bank-of-canada";
import { compareMonthEnds, type MonthEnd } from "../valuation/month-end";
import { checkPositionReport, type PositionCheck } from "../valuation/position-check";
import { checkPrices, printedRate, type PriceCheck, type Trade } from "../valuation/price-check";
import { distinctSplits, type BookedSplit, type DayPrice, type PriceBook, type Rate, type RateBook } from "../valuation/prices";
import { lastDay, lastWeekday } from "../workflow/schedule";
import { importedAccounts } from "./accounts";
import { completeRecords, coverageOf, enteredUntil, goneAccounts, INCOMPLETE, keptRecords, lastDayIn, unfinishedBatches, type SnapshotReport } from "./batches";
import type { ImportHost } from "./host";
import { readAccounts, type Progress } from "./import-service";
import { edits, storedToLedger } from "./mapping";

/** Reads only: nothing here changes Wealthfolio. */
export const notApproved = (e: unknown): boolean => (e as { code?: string })?.code === "ADDON_HOST_NOT_APPROVED";
export const HOW_TO_APPROVE = "To approve it, open Settings, then Add-ons, point at this add-on and choose the eye icon";

export interface ValuationHost extends Pick<ImportHost, "accounts" | "activities" | "storage"> {
  quotes: Pick<QuotesAPI, "getHistory">;
  portfolio: Pick<PortfolioAPI, "getHistoricalValuations">;
  exchangeRates: Pick<ExchangeRatesAPI, "getRatesForDates">;
  network: Pick<NetworkAPI, "request">;
}

export interface ValuationResult {
  months: (MonthEnd & { /** Wealthfolio's own total that day. */ wealthfolio: string | null })[];
  prices: PriceCheck[];
  position: PositionCheck | null;
  rateSource: string;
  warnings: string[];
}

const BASE = "CAD";

/** Transactions and prices, as Wealthfolio has them now. */
export async function readHoldings(host: ValuationHost, progress: Progress) {
  progress("Reading saved reports");
  const reports = await savedReports(host);
  const { coveredTo } = reports;
  const unfinished = (await unfinishedBatches(host)).size > 0;
  if (!coveredTo) throw new Error(unfinished ? "An import is not finished. Finish or undo it on the NDEX Importer page first" : "Import a Client Activity Report first");

  progress("Reading transactions");
  const all = await host.accounts.getAll(true);
  const { stored, foreign } = await readAccounts(host, all.filter((a) => !a.isArchived));
  const { idOf, gone } = importedAccounts(await keptRecords(host), all, stored);
  // Without one account its transfers would look like gains or losses in the others.
  if (gone.length) throw new Error(goneAccounts(gone));
  const activities: PerformanceActivity[] = stored.map((s) => ({
    ...storedToLedger(s), flow: s.metadata.flow as Flow, category: s.metadata.category,
  }));
  const accounts = new Map(all.map((a) => [a.id, a]));
  const accountOf = new Map(stored.map(({ metadata: { ndexAccount }, details }) =>
    [ndexAccount, accounts.get(idOf.get(ndexAccount)!) ?? accounts.get(details.accountId)!]));
  const accountCurrency = new Map([...accountOf].map(([ndexId, a]) => [ndexId, a.currency]));

  const assets = new Map<string, Set<string>>();
  const keyOf = new Map<string, string>();
  for (const s of stored) {
    const { assetId } = s.details;
    const { security } = storedToLedger(s);
    if (!assetId || !security) continue;
    const key = securityKey(security);
    keyOf.set(assetId, key);
    assets.set(key, (assets.get(key) ?? new Set()).add(assetId));
  }
  // A split entered by hand corrects prices from before it, even with no units left.
  const booked = (d: ActivityDetails, added: string | null): BookedSplit[] => (d.activityType === "SPLIT" && d.amount && keyOf.has(d.assetId)
    ? [{ security: keyOf.get(d.assetId)!, date: d.date.slice(0, 10), ratio: new Decimal(d.amount).toFixed(), added }] : []);
  const splits = distinctSplits([
    ...stored.flatMap((s) => booked(s.details, edits(s, ["amount"]).length ? null : s.metadata.imported.quantity ?? null)),
    ...foreign.flatMap((d) => booked(d, null)),
  ]);

  const prices: PriceBook = new Map();
  let done = 0;
  for (const [key, ids] of assets) {
    progress(`Reading prices (${++done} of ${assets.size})`);
    for (const id of ids) {
      const days = toDays(await host.quotes.getHistory(id));
      if (days.length > (prices.get(key)?.length ?? 0)) prices.set(key, days);
    }
  }

  return { reports, stored, activities, accountCurrency, accountIds: [...accountOf.values()].map((a) => a.id), prices, splits, warnings: unfinished ? [INCOMPLETE] : [] };
}

/** Everything a valuation needs, read from Wealthfolio as it stands now. */
export async function readPortfolio(host: ValuationHost, progress: Progress) {
  const { reports, stored, activities, accountCurrency, accountIds, prices, splits, warnings } = await readHoldings(host, progress);
  const { coveredTo } = reports;
  progress("Reading exchange rates");
  const firstDate = activities.reduce((d, a) => (a.date < d ? a.date : d), coveredTo);
  const rates = await exchangeRates(host, prices, firstDate, coveredTo, warnings);
  const input: PerformanceInput = { activities, accountCurrency, prices, rates, splits, coveredTo };
  return { reports, input, warnings, accountIds, priceChecks: checkPrices(tradesOf(stored), prices, rates, splits) };
}

/** Rebuilds every month-end NDEX reported, from what Wealthfolio holds now. */
export async function checkValuation(host: ValuationHost, progress: Progress = () => {}): Promise<ValuationResult> {
  const { reports: { months, position }, input, warnings, accountIds, priceChecks } = await readPortfolio(host, progress);
  if (!months.length && !position) throw new Error("Import a Monthly Rate of Return Report or a position report first");
  progress("Comparing with NDEX");
  const compared = compareMonthEnds(input, months);
  const own = await wealthfolioTotals(host, accountIds, compared, warnings);
  return {
    months: compared.map((m) => ({ ...m, wealthfolio: own.get(m.date) ?? null })),
    prices: priceChecks,
    position: position && checkPositionReport(input, position),
    rateSource: input.rates.source, warnings,
  };
}

/** NDEX's own figures from every import that was not undone. */
export async function savedReports(host: Pick<ValuationHost, "storage">) {
  const months = new Map<string, MonthlyPerformanceRow>();
  let position: PositionReport | null = null;
  let returns: RorSummary | null = null;
  const records = await completeRecords(host);
  // An import without an activity report has no start.
  const periods = records.flatMap(({ summary: { periodStart, periodEnd } }) => (periodStart ? [{ from: periodStart, to: periodEnd! }] : []));
  const coveredFrom = periods.map((p) => p.from).sort()[0] ?? "";
  const coveredTo = periods.map((p) => p.to).sort().at(-1) ?? "";
  // A report that was printed before its last day lacks what NDEX entered after that.
  const enteredTo = records.map(coverageOf).flatMap((c) => (c.from ? [enteredUntil(c)] : [])).sort().at(-1) ?? "";
  const raw = await Promise.all([...new Set(records.flatMap((r) => r.snapshots.map((s) => s.key)))].map((key) => host.storage.get(key)));
  // NDEX can correct a month afterwards, so the report it printed last counts.
  const reports = raw.flatMap((text) => (text ? [JSON.parse(text) as SnapshotReport] : []))
    .sort((a, b) => (a.header.createdOn ?? "").localeCompare(b.header.createdOn ?? ""));
  for (const report of reports) {
    if (report.header.currency !== BASE) throw new Error(`The saved ${report.kind} report is in ${report.header.currency}, not ${BASE}`);
    // A month that was still running when the report was made says nothing about its end.
    const ended = (month: string, to = report.header.periodEnd!) => enteredUntil({ to, createdOn: report.header.createdOn }) >= lastWeekday(lastDay(month));
    if (report.kind === "performance") report.months.filter((m) => ended(m.period)).forEach((m) => months.set(m.period, m));
    else if (report.kind === "ror-summary") {
      if (ended(report.endingDate.slice(0, 7), report.endingDate) && (!returns || report.endingDate > returns.endingDate)) returns = report;
    } else if (!position || lastDayIn(report) >= lastDayIn(position)) position = report;
  }
  return { months: [...months.values()].sort((a, b) => a.period.localeCompare(b.period)), position: position as PositionReport | null, returns: returns as RorSummary | null, coveredFrom, coveredTo, enteredTo };
}

function tradesOf(stored: Awaited<ReturnType<typeof readAccounts>>["stored"]): Trade[] {
  return stored.flatMap((s) => {
    const { details: d, metadata } = s;
    const { security } = storedToLedger(s);
    return (d.activityType === "BUY" || d.activityType === "SELL") && security && d.quantity && d.unitPrice
      ? [{
          security: securityKey(security), date: d.date.slice(0, 10), units: d.quantity, unitPrice: d.unitPrice,
          currency: d.currency, printedRate: printedRate(metadata.sources[0]?.description ?? ""),
        }] : [];
  });
}

/** One price per day. A price typed in by hand wins over a downloaded one. */
function toDays(quotes: Quote[]): DayPrice[] {
  const byDay = new Map<string, Quote>();
  for (const q of quotes) {
    const date = q.timestamp.slice(0, 10);
    if (!byDay.has(date) || q.dataSource === "MANUAL") byDay.set(date, q);
  }
  return [...byDay].sort(([a], [b]) => a.localeCompare(b)).flatMap(([date, q]) => {
    const close = new Decimal(q.close);
    if (close.lte(0)) return [];
    // Some sources give only a close.
    const [low, high] = [q.low, q.high].map((x) => (Number(x) > 0 ? new Decimal(x) : close)) as [Decimal, Decimal];
    return [{ date, close, low: Decimal.min(low, close), high: Decimal.max(high, close), currency: q.currency }];
  });
}

async function exchangeRates(
  host: ValuationHost, prices: PriceBook, from: string, to: string, warnings: string[],
): Promise<RateBook> {
  try {
    const response = await host.network.request({ url: ratesUrl(`${Number(from.slice(0, 4)) - 1}-12-15`, to), timeoutSecs: 20 });
    if (response.status !== 200) throw new Error(`status ${response.status}`);
    return { base: BASE, source: "Bank of Canada", rates: new Map([["USD", readRates(response.body)]]) };
  } catch (e) {
    const denied = notApproved(e);
    warnings.push(`${denied ? "This add-on is not approved to contact the Bank of Canada" : "The Bank of Canada could not be reached"}. ` +
      `Wealthfolio's own exchange rates were used instead. They can be up to a day off, so US holdings are valued less exactly${denied ? `. ${HOW_TO_APPROVE}` : ""}`);
    // Only days with a market price are ever looked up.
    const days = [...new Set([...prices.values()].flatMap((d) => d.map((x) => x.date)))].filter((d) => d >= from && d <= to).sort();
    const results = await host.exchangeRates.getRatesForDates(days.map((date) => ({ fromCurrency: "USD", toCurrency: BASE, date })));
    const usd: Rate[] = results.flatMap((r) => (r.rate ? [{ date: r.date, rate: String(r.rate) }] : []));
    return { base: BASE, source: "Wealthfolio", rates: new Map([["USD", usd]]) };
  }
}

async function wealthfolioTotals(
  host: ValuationHost, accountIds: string[], months: MonthEnd[], warnings: string[],
): Promise<Map<string, string>> {
  if (!months.length || !accountIds.length) return new Map();
  try {
    const rows: AccountValuation[] = await host.portfolio.getHistoricalValuations(
      { type: "accounts", accountIds }, months[0]!.date, months[months.length - 1]!.date);
    if (rows.some((r) => r.baseCurrency !== BASE)) {
      warnings.push(`Wealthfolio's base currency is not ${BASE}, so its own totals are not shown`);
      return new Map();
    }
    return new Map(rows.map((r) => [r.valuationDate.slice(0, 10), new Decimal(r.totalValueBase).toFixed(2)]));
  } catch {
    warnings.push("Wealthfolio is still calculating its own totals. Check again in a minute to see them");
    return new Map();
  }
}
