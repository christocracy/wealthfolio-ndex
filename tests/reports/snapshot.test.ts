/**
 * Holds one account that mixes currencies against figures copied from NDEX's web page for one day. Both the figures and
 * the reports live outside Git, see private/. Skipped when absent.
 */
import Decimal from "decimal.js";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parseDocument } from "../../src/ingestion/parse-document";
import type { ActivityReport } from "../../src/ingestion/types";
import type { NormalizedActivity } from "../../src/normalization/types";
import { planImport } from "../../src/persistence/import-service";
import { replay } from "../../src/reconciliation/ledger";
import { printedRate } from "../../src/valuation/price-check";
import { FakeHost } from "../support/fake-host";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const folder = join(root, "private");
const read = (file: string) => JSON.parse(readFileSync(join(folder, file), "utf8"));
const names = existsSync(folder) ? readdirSync(folder).filter((f) => /^snapshot-.*\.json$/.test(f)).sort() : [];
const dir = existsSync(join(folder, "expected.json")) ? resolve(root, read("expected.json").reportsDir) : "";
const available = names.length > 0 && Boolean(dir) && existsSync(dir);

/** Units and their average cost in the account's currency. It shares no code with the add-on. */
function costs(activities: NormalizedActivity[]) {
  const held = new Map<string, { units: Decimal; cost: Decimal }>();
  for (const a of activities) {
    if (!a.security || !a.quantity) continue;
    const { units, cost } = held.get(a.security.symbol) ?? { units: new Decimal(0), cost: new Decimal(0) };
    const n = new Decimal(a.quantity);
    if (a.type === "BUY") held.set(a.security.symbol, { units: units.plus(n), cost: cost.plus(a.amount!) });
    else if (a.type === "TRANSFER_IN") held.set(a.security.symbol, { units: units.plus(n), cost: cost.plus(n.times(a.unitPrice!)) });
    else if (a.type === "SPLIT") held.set(a.security.symbol, { units: units.plus(n), cost });
    else if (a.type === "SELL" || a.type === "TRANSFER_OUT") held.set(a.security.symbol, { units: units.minus(n), cost: cost.times(units.minus(n)).div(units) });
  }
  return held;
}

// A file without any test counts as failed, so without snapshots there is one to skip.
describe.skipIf(!available).each(names.length ? names : ["none"])("figures from NDEX's web page, %s", (name) => {
  const s = available ? read(name) : null;
  const D = (x: Decimal.Value) => new Decimal(x);
  let report: ActivityReport;
  let own: NormalizedActivity[];

  beforeAll(async () => {
    const files = readdirSync(dir).filter((f) => f.endsWith(".pdf")).sort();
    const documents = await Promise.all(files.map((f) => parseDocument(f, new Uint8Array(readFileSync(join(dir, f))))));
    const plan = await planImport(new FakeHost(), documents);
    report = plan.activity!.report;
    own = plan.normalized!.activities.filter((a) => a.accountId === s.account && a.date <= s.asOf).sort((a, b) => a.date.localeCompare(b.date));
  });

  // Amounts are compared as true or false, so that a failure prints nothing private.
  it("add up", () => {
    const h = s.holding;
    expect(D(s.securitiesBook).plus(s.cash).eq(s.accountBook)).toBe(true);
    expect(D(s.securitiesMarket).plus(s.cash).eq(s.accountMarket)).toBe(true);
    expect(D(s.securitiesMarket).minus(s.securitiesBook).eq(s.unrealizedGain)).toBe(true);
    // The US price is converted once.
    expect(D(h.units).times(h.priceUsd).times(h.valuationRate).toFixed(2) === h.marketValue).toBe(true);
    expect(D(h.marketValue).minus(h.bookValue).eq(h.gain)).toBe(true);
  });

  it("have the currency and the book value that is imported", () => {
    const account = report.accounts.find((a) => a.accountId === s.account)!;
    expect([account.currency, [...new Set(own.map((a) => a.currency))]]).toEqual([s.currency, [s.currency]]);
    // NDEX rounds every holding before it adds them up.
    const total = [...costs(own).values()].reduce((sum, { cost }) => sum.plus(cost.toDecimalPlaces(2)), D(0));
    expect(total.toFixed(2) === s.securitiesBook).toBe(true);
  });

  it("have the units, the cost and NDEX's own exchange rate of the US holding", () => {
    const h = s.holding;
    const { units, cost } = costs(own).get(h.symbol)!;
    expect([units.eq(h.units), cost.toFixed(2) === h.bookValue]).toEqual([true, true]);
    // Only right while none was sold, which would take the dollars of an average unit along.
    const trades = own.filter((a) => a.security?.symbol === h.symbol && (a.type === "BUY" || a.type === "SELL"));
    expect(trades.every((a) => a.type === "BUY")).toBe(true);
    const usd = trades.reduce((sum, a) => sum.plus(D(a.amount!).div(printedRate(a.sources[0]!.description)!).toDecimalPlaces(2)), D(0));
    expect([usd.div(units).toFixed(4) === h.averageCostUsd, cost.div(usd).toFixed(6) === h.costRate]).toEqual([true, true]);
  });

  it("have the cash that is imported, once a report reaches that day", () => {
    const cash = replay(own).cash.get(s.account)!;
    const { periodEnd } = report.header;
    // An older report cannot have it, and must not be made to agree.
    if (periodEnd! < s.asOf) expect(cash.eq(report.accounts.find((a) => a.accountId === s.account)!.closingCash)).toBe(true);
    else expect(cash.eq(s.cash)).toBe(true);
  });
});
