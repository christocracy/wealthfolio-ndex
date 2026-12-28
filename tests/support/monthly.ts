import { vi } from "vitest";
import { parseDocument } from "../../src/ingestion/parse-document";
import { commitImport, planImport } from "../../src/persistence/import-service";
import { runUpdate, type Timing, type UpdateResult } from "../../src/persistence/monthly-service";
import { savePlan } from "../../src/persistence/retirement-service";
import type { Owner } from "../../src/retirement/plan";
import { FakeHost } from "./fake-host";
import { activityPdf, performancePdf } from "./ndex-pdf";
import { full } from "./plan";
import { activity } from "./scenario";

const TICKERS = ["VFV.TO", "XIC.TO", "XEQT.TO", "GLD", "XBB.TO", "XDG.TO", "XEI.TO", "BAM.TO", "BN.TO", "CSU.TO", "DOL.TO", "ENB.TO", "FTS.TO", "CNR.TO", "TD.TO"];
const DATES = Array.from({ length: 59 }, (_, i) => new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10));
export const PRICES = [["CLF|CAD", 18], ["CLF|USD", 75], ["ZCS|CAD", 14], ["VCIT|USD", 82], ["XLB|USD", 50], ["EWL|USD", 45]] as const;
export const FAST: Timing = { finish: 200, retry: 1 };
export const NOW = new Date("2030-03-04T15:00:00Z");
export const setPrices = (host: FakeHost, factor = 1) => { for (const [id, close] of PRICES) host.priceTable.set(id, DATES.map((d) => [d, close * factor] as const)); };

/** Leaves out every price after a day, as when the newest have not come yet. */
export const endPrices = (host: FakeHost, last: string) => { for (const [id, days] of host.priceTable) host.priceTable.set(id, days.filter(([d]) => d <= last)); };

/** Imports reports, a minute after the ones before. */
let imports = 0;
export async function importReports(host: FakeHost, ...pdfs: Uint8Array[]) {
  const documents = await Promise.all(pdfs.map((pdf, i) => parseDocument(`${i}.pdf`, pdf)));
  return commitImport(host, await planImport(host, documents), undefined, new Date(NOW.getTime() + ++imports * 60_000));
}

/** An update with its real waiting times, on a simulated clock. Things happen at the given seconds after it asks for prices. */
export async function timedUpdate(host: FakeHost, ...events: [second: number, what: () => void][]): Promise<{ result: UpdateResult; seconds: number }> {
  const { onSync } = host;
  vi.useFakeTimers({ now: NOW });
  try {
    host.onSync = () => { for (const [at, what] of events) setTimeout(what, at * 1000); return "silent"; };
    let ended = 0;
    const update = runUpdate(host).finally(() => { ended = Date.now(); });
    while (!ended) await vi.advanceTimersByTimeAsync(1000);
    return { result: await update, seconds: (ended - NOW.getTime()) / 1000 };
  } finally {
    host.onSync = onSync;
    vi.useRealTimers();
  }
}

/** An empty Wealthfolio that can look up every price and rate the invented household needs. */
export function emptyHost(prices = true): FakeHost {
  const host = new FakeHost();
  if (prices) setPrices(host);
  host.bankOfCanada = DATES.map((d) => [d, "1.4000"]);
  host.benchmarkPrices = new Map(TICKERS.map((t) => [t, ["2029-12-28", ...DATES].map((d): [string, number] => [d, 10])]));
  return host;
}

/** An invented household whose prices never move, so XLB disagrees with its trades and February with NDEX. Right after its first import. */
export async function household({ prices = true, plan = true } = {}): Promise<FakeHost> {
  const host = emptyHost(prices);
  const documents = [
    await parseDocument("a.pdf", await activityPdf(activity())),
    await parseDocument("p.pdf", await performancePdf([["February 2030", "70,000", "0", "0", "0", "71,000", "1,000", "1.43%", "2.00%"]])),
  ];
  await commitImport(host, await planImport(host, documents));
  const owners: Record<string, Owner> = {};
  for (const [i, a] of host.accountRows.entries()) {
    host.worth.set(a.id, { total: `${(i + 1) * 10000}.25` });
    owners[a.id] = a.group === "Non-registered" ? "HoldCo" : i % 2 ? "Spouse" : "Personal";
  }
  if (plan) await savePlan(host, full({ owners, balances: [] }));
  return host;
}
