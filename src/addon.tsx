import type { AddonContext, AddonEnableFunction } from "@wealthfolio/addon-sdk";
import { useEffect, type ReactNode } from "react";
import type { ImportHost } from "./persistence/host";
import type { MonthlyHost } from "./persistence/monthly-service";
import { ImporterPage } from "./ui/importer-page";
import { PerformancePage } from "./ui/performance-page";
import { RetirementPage } from "./ui/retirement-page";

type Host = ImportHost & MonthlyHost;
let host: Host | undefined;

/** Names each host call it needs, which is also how Wealthfolio audits permissions. */
function connect(ctx: AddonContext): Host {
  return {
    accounts: {
      getAll: (includeArchived) => (includeArchived ? (ctx.api.accounts.getAll as Host["accounts"]["getAll"])(true) : ctx.api.accounts.getAll()),
      create: (account) => ctx.api.accounts.create(account),
    },
    activities: {
      getAll: (accountId) => ctx.api.activities.getAll(accountId),
      checkImport: (rows) => ctx.api.activities.checkImport(rows),
      import: (rows) => ctx.api.activities.import(rows),
      saveMany: (request) => ctx.api.activities.saveMany(request),
      getTransferPair: (id) => ctx.api.activities.getTransferPair(id),
      linkTransfer: (a, b) => ctx.api.activities.linkTransfer(a, b),
      unlinkTransfer: (a, b) => ctx.api.activities.unlinkTransfer(a, b),
    },
    storage: ctx.api.storage,
    quotes: { getHistory: (assetId) => ctx.api.quotes.getHistory(assetId) },
    portfolio: {
      getHistoricalValuations: (scope, from, to) => ctx.api.portfolio.getHistoricalValuations(scope, from, to),
      getLatestValuations: (accountIds) => ctx.api.portfolio.getLatestValuations(accountIds),
    },
    alternativeAssets: { getAll: () => ctx.api.alternativeAssets.getAll() },
    exchangeRates: { getRatesForDates: (pairs) => ctx.api.exchangeRates.getRatesForDates(pairs) },
    network: { request: (request) => ctx.api.network.request(request) },
    market: { sync: (assetIds, refetchAll) => ctx.api.market.sync(assetIds, refetchAll) },
    events: {
      market: { onSyncStart: (callback) => ctx.api.events.market.onSyncStart(callback) },
      portfolio: {
        onUpdateComplete: (callback) => ctx.api.events.portfolio.onUpdateComplete(callback),
        onUpdateError: (callback) => ctx.api.events.portfolio.onUpdateError(callback),
      },
    },
    files: { openSaveDialog: (content, fileName) => ctx.api.files.openSaveDialog(content, fileName) },
  };
}

/** Wealthfolio keeps a page while you are elsewhere, and draws it with a new location when you come back. */
interface Visit { location?: unknown }
/** The three pages scroll as one, so each would open where the last one was left. */
function Top({ children }: { children: ReactNode }) {
  useEffect(() => { window.scrollTo(0, 0); }, []);
  return children;
}
const Importer = ({ location }: Visit) => (host ? <Top><ImporterPage host={host} visit={location} /></Top> : null);
const Performance = () => (host ? <Top><PerformancePage host={host} /></Top> : null);
const Retirement = ({ location }: Visit) => (host ? <Top><RetirementPage host={host} visit={location} /></Top> : null);

/** The Mac app removes the page menu from its own window, but not from in here, where Reload would stop an import. */
function hidePageMenu(event: MouseEvent): void {
  const editable = event.target instanceof Element && event.target.closest("input, textarea");
  if (!editable && window.getSelection()?.isCollapsed !== false) event.preventDefault();
}

const enable: AddonEnableFunction = (ctx) => {
  host = connect(ctx);
  ctx.router.add({ id: "ndex-importer", path: "/addons/ndex-importer", component: Importer });
  ctx.router.add({ id: "ndex-performance", path: "/addons/ndex-importer/performance", component: Performance });
  ctx.router.add({ id: "ndex-retirement", path: "/addons/ndex-importer/retirement", component: Retirement });
  window.addEventListener("contextmenu", hidePageMenu);
  // Without any word spacing, the Mac app measures text narrower than it draws it: headings lose the end of their last letter, and some spaces shrink.
  document.body.style.wordSpacing = "0.01px";
  ctx.onDisable(() => {
    window.removeEventListener("contextmenu", hidePageMenu);
    host = undefined;
  });
};

export default enable;
