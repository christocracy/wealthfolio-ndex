/** An in-memory Wealthfolio with the import rules this add-on relies on. */
import type { Account, AccountValuation, ActivityDetails, ActivityImport, Quote } from "@wealthfolio/addon-sdk";
import Decimal from "decimal.js";
import { ADDON_ID, type ImportHost } from "../../src/persistence/host";
import type { MonthlyHost } from "../../src/persistence/monthly-service";

export class FakeHost implements ImportHost, MonthlyHost {
  accountRows: Account[] = [];
  rows: (ActivityDetails & { group?: string; external?: boolean })[] = [];
  kv = new Map<string, string>();
  failNextImport = false;
  /** Tickers looked up online, one entry per lookup. */
  lookups: string[] = [];
  /** Asset id ("SYMBOL|CCY") -> [date, close] or [date, low, high, close]. */
  priceTable = new Map<string, (readonly [string, number] | readonly [string, number, number, number])[]>();
  bankOfCanada: [string, string][] | Error = new Error("offline");
  hostRate = 1.4;
  ownTotals = new Map<string, number>();
  /** Account id -> what Wealthfolio says it is worth today, in the base currency. */
  worth = new Map<string, { total: string; status?: string; base?: string }>();
  others: Record<string, unknown>[] = [];
  requests: string[] = [];
  /** Ticker -> [date, close, dividend], as Yahoo Finance would send them. */
  benchmarkPrices: Map<string, [string, number, number?][]> | Error = new Error("offline");
  /** What a price refresh brings, and how it ends. */
  onSync: () => "finished" | "failed" | "silent" = () => "finished";
  synced: string[][] = [];
  listeners = { started: new Set<() => void>(), finished: new Set<() => void>(), failed: new Set<() => void>() };
  /** What Wealthfolio's jobs announce, to anyone listening. */
  signal = (...what: ("started" | "finished" | "failed")[]) => { for (const w of what) this.listeners[w].forEach((f) => f()); };
  saved: { name: string; content: string }[] = [];
  private next = 1;

  accounts = {
    getAll: async (includeArchived = false) => this.accountRows.filter((a) => includeArchived || !a.isArchived),
    create: async (a: unknown) => {
      const account = { ...(a as Account), id: `acc-${this.next++}`, createdAt: new Date(), updatedAt: new Date() };
      this.accountRows.push(account);
      return account;
    },
  };
  storage = {
    get: async (k: string) => this.kv.get(k) ?? null,
    set: async (k: string, v: string) => {
      if (k.length > 128 || !/^[\w.:-]+$/.test(k)) throw new Error(`Bad storage key ${k}`);
      // Wealthfolio's rule, although its documentation says 1 MiB: a value has to fit in one sync message.
      if (Buffer.byteLength(JSON.stringify({ addon_id: ADDON_ID, key: k, value: v })) > 250_000) throw new Error("Value too large");
      this.kv.set(k, v);
    },
    delete: async (k: string) => { this.kv.delete(k); },
  };
  activities = {
    // Hides those of archived accounts, also when asked for one by its id.
    getAll: async (accountId?: string) => this.rows.filter((r) => (!accountId || r.accountId === accountId)
      && !this.accountRows.find((a) => a.id === r.accountId)?.isArchived).map((r) => ({ ...r })),
    checkImport: async (rows: ActivityImport[]) => {
      // The real server refuses the whole request when a row has no symbol field.
      if (rows.some((r) => typeof r.symbol !== "string")) throw new Error("missing field `symbol`");
      return rows.map((r) => {
        if (!r.symbol || r.exchangeMic) return { ...r };
        this.lookups.push(r.symbol);
        return { ...r, exchangeMic: "ARCX" };
      });
    },
    import: async (rows: ActivityImport[]) => {
      if (this.failNextImport) { this.failNextImport = false; throw new Error("Connection lost"); }
      let imported = 0;
      const start = this.rows.length;
      for (const r of rows) {
        const sourceRecordId = `addon:${ADDON_ID}:${r.sourceRecordId}`;
        if (this.rows.some((x) => x.sourceRecordId === sourceRecordId && x.accountId === r.accountId)) continue;
        imported++;
        // Wealthfolio passes decimals on as 64-bit numbers, so a long one comes back with other last digits.
        const s = (v: unknown) => (v === undefined || v === null ? null : new Decimal(Number(v)).toFixed());
        this.rows.push({
          id: `act-${this.next++}`, accountId: r.accountId, activityType: r.activityType, subtype: r.subtype ?? null, status: "POSTED",
          date: `${String(r.date).slice(0, 10)}T00:00:00+00:00`, quantity: s(r.quantity)?.replace("-", "") ?? null, unitPrice: s(r.unitPrice), amount: s(r.amount),
          fee: null, tax: s(r.tax), currency: r.currency!, comment: r.comment ?? null, assetSymbol: r.symbol ?? "", assetId: r.assetId ?? (r.symbol ? `${r.symbol}|${r.quoteCcy}` : ""),
          exchangeMic: r.exchangeMic ?? null,
          sourceRecordId, metadata: { addons: { [ADDON_ID]: r.metadata } }, isUserModified: false, needsReview: false,
          createdAt: "", updatedAt: "", accountName: "", accountCurrency: "", ...(r.isExternal === undefined ? {} : { external: r.isExternal }),
        } as ActivityDetails);
      }
      // Wealthfolio links cash transfers itself: the first of the same day, currency and amount in another account, whatever the row says.
      const cash = this.rows.slice(start).filter((r) => !r.assetId);
      for (const into of cash.filter((r) => r.activityType === "TRANSFER_IN")) {
        const out = cash.find((r) => r.activityType === "TRANSFER_OUT" && !r.group && r.accountId !== into.accountId
          && r.date === into.date && r.currency === into.currency && r.amount === into.amount);
        if (out) into.group = out.group = `g-${this.next++}`;
      }
      return { activities: rows, importRunId: "run", summary: { total: rows.length, imported, skipped: rows.length - imported, duplicates: rows.length - imported, assetsCreated: 0, success: true } };
    },
    // Deletes both sides of a linked transfer, whoever made the other one.
    saveMany: async ({ deleteIds = [] }: { deleteIds?: string[] }) => {
      const groups = new Set(this.rows.filter((r) => r.group && deleteIds.includes(r.id)).map((r) => r.group));
      this.rows = this.rows.filter((r) => !deleteIds.includes(r.id) && !(r.group && groups.has(r.group)));
      return { created: [], updated: [], deleted: [], createdMappings: [], errors: [] };
    },
    linkTransfer: async (a: string, b: string) => {
      const [x, y] = [a, b].map((id) => this.rows.find((r) => r.id === id)!);
      if (x!.group || y!.group) throw new Error("Already linked");
      if (x!.assetId !== y!.assetId) throw new Error("Security transfer legs use different assets");
      x!.group = y!.group = `g-${this.next++}`;
      x!.isUserModified = y!.isUserModified = true; // as the real server does
      return [x, y] as never;
    },
    unlinkTransfer: async (a: string, b: string) => {
      const [x, y] = [a, b].map((id) => this.rows.find((r) => r.id === id)!);
      if (!x!.group || x!.group !== y!.group) throw new Error("Not a linked pair");
      delete x!.group; delete y!.group;
      return [x, y] as never;
    },
    getTransferPair: async (id: string) => {
      const g = this.rows.find((r) => r.id === id)?.group;
      const legs = g ? this.rows.filter((r) => r.group === g) : [];
      return legs.length === 2
        ? ({ transferIn: legs.find((l) => l.activityType === "TRANSFER_IN"), transferOut: legs.find((l) => l.activityType === "TRANSFER_OUT") } as never)
        : null;
    },
  } as ImportHost["activities"];

  quotes = {
    getHistory: async (assetId: string) => (this.priceTable.get(assetId) ?? []).map((d) => {
      const [low, high, close] = d.length === 2 ? [d[1], d[1], d[1]] : [d[1], d[2], d[3]];
      return { timestamp: `${d[0]}T14:30:00Z`, assetId, low, high, close, currency: assetId.split("|")[1]!, dataSource: "YAHOO" } as Quote;
    }),
  };
  portfolio = {
    getHistoricalValuations: async () => [...this.ownTotals].map(([valuationDate, totalValueBase]) =>
      ({ valuationDate, totalValueBase, baseCurrency: "CAD" }) as AccountValuation),
    getLatestValuations: async (ids: string[]) => ids.flatMap((accountId) => {
      const w = this.worth.get(accountId);
      return w ? [{ accountId, valuationDate: "2030-06-14", totalValueBase: Number(w.total), baseCurrency: w.base ?? "CAD", valueStatus: w.status ?? "complete" } as AccountValuation] : [];
    }),
  };
  market = {
    sync: async (assetIds: string[]) => {
      this.synced.push(assetIds);
      const outcome = this.onSync();
      if (outcome !== "silent") setTimeout(() => this.signal("started", outcome), 1);
    },
  };
  private listen = (outcome: "started" | "finished" | "failed", callback: (event: never) => void) => {
    const listener = () => callback({} as never);
    this.listeners[outcome].add(listener);
    return () => { this.listeners[outcome].delete(listener); };
  };
  events: MonthlyHost["events"] = {
    market: { onSyncStart: async (callback) => this.listen("started", callback as never) },
    portfolio: {
      onUpdateComplete: async (callback) => this.listen("finished", callback as never),
      onUpdateError: async (callback) => this.listen("failed", callback as never),
    },
  };
  files = { openSaveDialog: async (content: Uint8Array | Blob | string, name: string) => { this.saved.push({ name, content: String(content) }); return true; } };
  alternativeAssets = { getAll: async () => this.others as never };
  exchangeRates = {
    getRatesForDates: async (pairs: { fromCurrency: string; toCurrency: string; date: string }[]) =>
      pairs.map((p) => ({ ...p, rate: this.hostRate, error: null })),
  };
  network = {
    request: async ({ url }: { url: string }) => {
      this.requests.push(url);
      if (new URL(url).hostname === "query1.finance.yahoo.com") {
        if (this.benchmarkPrices instanceof Error) throw this.benchmarkPrices;
        const days = this.benchmarkPrices.get(decodeURIComponent(new URL(url).pathname.split("/").pop()!));
        return days ? { status: 200, headers: {}, body: yahooChart(days) } : { status: 404, headers: {}, body: "" };
      }
      if (this.bankOfCanada instanceof Error) throw this.bankOfCanada;
      return { status: 200, headers: {}, body: JSON.stringify({ observations: this.bankOfCanada.map(([d, v]) => ({ d, FXUSDCAD: { v } })) }) };
    },
  };
}

/** Leaves out Yahoo's adjusted prices, so that check is skipped unless a test adds them. */
export function yahooChart(days: [string, number, number?][], adjclose?: number[]): string {
  const seconds = (d: string) => Date.parse(`${d}T14:30:00Z`) / 1000;
  return JSON.stringify({ chart: { error: null, result: [{
    meta: { currency: "CAD", gmtoffset: -18000 }, timestamp: days.map(([d]) => seconds(d)),
    events: { dividends: Object.fromEntries(days.flatMap(([d, , amount]) => (amount ? [[seconds(d), { amount, date: seconds(d) }]] : []))) },
    indicators: { quote: [{ close: days.map(([, c]) => c) }], ...(adjclose ? { adjclose: [{ adjclose }] } : {}) },
  }] } });
}
