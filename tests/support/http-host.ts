/**
 * A real Wealthfolio server behind the same interface the add-on uses. Rows are
 * namespaced here the way the app does it for add-ons (type-bridge.ts).
 */
import type { Account, ActivityDetails, ActivityImport } from "@wealthfolio/addon-sdk";
import { ADDON_ID, type ImportHost } from "../../src/persistence/host";
import type { MonthlyHost } from "../../src/persistence/monthly-service";
import type { RetirementHost } from "../../src/persistence/retirement-service";
import type { ValuationHost } from "../../src/persistence/valuation-service";

export interface Holding { type: string; symbol: string | null; mic: string | null; currency: string; quantity: string; cost: string | null }

export class HttpHost implements ImportHost, MonthlyHost {
  /** Test-only listing for US tickers, for a server that cannot look them up. */
  constructor(private readonly base: string, private readonly offlineUsMic?: string) {}

  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.base}/api/v1${path}`, {
      method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path.split("?")[0]}: ${response.status} ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : null) as T;
  }

  private rows = (rows: ActivityImport[]) => ({
    activities: rows.map(({ sourceRecordId, metadata, ...row }) => ({
      ...row,
      ...(this.offlineUsMic && row.symbol && !row.exchangeMic ? { exchangeMic: this.offlineUsMic } : {}),
      sourceRecordId: `addon:${ADDON_ID}:${sourceRecordId}`, metadata: { addons: { [ADDON_ID]: metadata } },
    })),
  });

  accounts: ImportHost["accounts"] = {
    getAll: (includeArchived) => this.call<Account[]>("GET", `/accounts${includeArchived ? "?includeArchived=true" : ""}`),
    create: (account) => this.call<Account>("POST", "/accounts", account),
  };
  activities: ImportHost["activities"] = {
    getAll: async (accountId) => (await this.call<{ data: ActivityDetails[] }>("POST", "/activities/search", {
      page: 0, pageSize: Number.MAX_SAFE_INTEGER, ...(accountId ? { accountIdFilter: [accountId] } : {}),
    })).data,
    checkImport: async (rows) => {
      const checked = await this.call<ActivityImport[]>("POST", "/activities/import/check", this.rows(rows));
      return checked.map((row, i) => ({ ...row, sourceRecordId: rows[i]!.sourceRecordId, metadata: rows[i]!.metadata }));
    },
    import: (rows) => this.call("POST", "/activities/import", this.rows(rows)),
    saveMany: (request) => this.call("POST", "/activities/bulk", request),
    linkTransfer: (activityAId, activityBId) => this.call("POST", "/activities/link", { activityAId, activityBId }),
    unlinkTransfer: (activityAId, activityBId) => this.call("POST", "/activities/unlink", { activityAId, activityBId }),
    getTransferPair: (id) => this.call("GET", `/activities/${id}/transfer-pair`),
  };
  storage: ImportHost["storage"] = {
    get: (key) => this.call<string | null>("GET", `/addons/storage/${ADDON_ID}/${key}`),
    set: (key, value) => this.call("PUT", `/addons/storage/${ADDON_ID}/${key}`, { value }),
    delete: (key) => this.call("DELETE", `/addons/storage/${ADDON_ID}/${key}`),
  };

  quotes: ValuationHost["quotes"] = {
    getHistory: (assetId) => this.call("GET", `/market-data/quotes/history?symbol=${encodeURIComponent(assetId)}`),
  };
  portfolio: ValuationHost["portfolio"] & RetirementHost["portfolio"] = {
    getHistoricalValuations: (filter, startDate, endDate) =>
      this.call("POST", "/valuations/history/query", { filter, startDate, endDate }),
    getLatestValuations: (ids) => this.call("GET", `/valuations/latest?${ids.map((id) => `accountIds[]=${encodeURIComponent(id)}`).join("&")}`),
  };
  alternativeAssets: RetirementHost["alternativeAssets"] = { getAll: () => this.call("GET", "/alternative-holdings") };
  exchangeRates: ValuationHost["exchangeRates"] = {
    getRatesForDates: (pairs) => this.call("POST", "/exchange-rates/historical", { pairs }),
  };
  /** Wealthfolio's own returns for every account together, in percent per year. */
  async ownReturns(startDate: string, endDate: string): Promise<{ timeWeighted: number; moneyWeighted: number }> {
    const accountIds = (await this.accounts.getAll()).map((a) => a.id);
    const { returns } = await this.call<{ returns: Record<"twr" | "moneyWeighted", { annualized: number }> }>("POST", "/performance/history",
      { itemType: "account", itemId: "", filter: { type: "accounts", accountIds }, startDate, endDate });
    return { timeWeighted: returns.twr.annualized * 100, moneyWeighted: returns.moneyWeighted.annualized * 100 };
  }

  /** Stands in for the app's network broker. */
  network: ValuationHost["network"] = {
    request: async ({ url, headers }) => {
      const response = await fetch(url, { headers });
      return { status: response.status, headers: {}, body: await response.text() };
    },
  };

  market: MonthlyHost["market"] = { sync: (assetIds, refetchAll) => this.call("POST", "/market-data/sync", { assetIds, refetchAll }) };
  private callbacks = new Set<{ name: string; callback: (event: never) => void }>();
  private stream: Promise<AbortController> | null = null;
  /** The server announces its work on an event stream. One for all listeners, or the end of a job could overtake its start. */
  private listen = async (name: string, callback: (event: never) => void) => {
    const listener = { name, callback };
    this.callbacks.add(listener);
    await (this.stream ??= this.openStream());
    return async () => {
      this.callbacks.delete(listener);
      if (this.callbacks.size || !this.stream) return;
      const open = this.stream;
      this.stream = null;
      (await open).abort();
    };
  };
  private async openStream(): Promise<AbortController> {
    const stop = new AbortController();
    const response = await fetch(`${this.base}/api/v1/events/stream`, { signal: stop.signal });
    if (!response.ok) throw new Error(`Event stream: ${response.status}`);
    void (async () => {
      let text = "";
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        text += new TextDecoder().decode(chunk);
        const events = text.split("\n\n");
        text = events.pop()!;
        for (const e of events)
          for (const l of this.callbacks) if (e.split("\n").some((line) => line.replace(/^event: ?/, "") === l.name)) l.callback({} as never);
      }
    })().catch(() => {});
    return stop;
  }
  events: MonthlyHost["events"] = {
    market: { onSyncStart: (callback) => this.listen("market:sync-start", callback) },
    portfolio: {
      onUpdateComplete: (callback) => this.listen("portfolio:update-complete", callback),
      onUpdateError: (callback) => this.listen("portfolio:update-error", callback),
    },
  };
  files: MonthlyHost["files"] = { openSaveDialog: async () => { throw new Error("A server has no save dialog"); } };

  /**
   * For a server without internet access. Wealthfolio skips a purchase it cannot
   * convert, so it needs some rate; cash and units do not depend on its value.
   */
  async prepareOffline(): Promise<void> {
    for (const p of await this.call<{ id: string; priority: number }[]>("GET", "/providers/settings"))
      await this.call("PUT", "/providers/settings", { providerId: p.id, priority: p.priority, enabled: false });
    await this.call("POST", "/exchange-rates", { fromCurrency: "USD", toCurrency: "CAD", rate: "1.4", source: "MANUAL" });
  }

  async holdings(accountId: string): Promise<Holding[]> {
    const rows = await this.call<{ holdingType: string; quantity: unknown; localCurrency: string; costBasis?: { local: unknown }; instrument?: { symbol: string; exchangeMic?: string } }[]>(
      "GET", `/holdings?accountId=${encodeURIComponent(accountId)}`);
    return rows.map((h) => ({
      type: h.holdingType, symbol: h.instrument?.symbol ?? null, mic: h.instrument?.exchangeMic ?? null,
      currency: h.localCurrency, quantity: String(h.quantity), cost: h.costBasis ? String(h.costBasis.local) : null,
    }));
  }
}
