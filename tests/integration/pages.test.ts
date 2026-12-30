/** The three pages as you use them: switching between them, and what each still shows afterwards. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listUpdates } from "../../src/persistence/monthly-service";
import { readSettings } from "../../src/persistence/performance-service";
import { dyingHost, leaveUnfinished } from "../support/cut-off";
import type { FakeHost } from "../support/fake-host";
import { emptyHost, household, importReports, NOW } from "../support/monthly";
import { activityPdf, onePdf, otherPdf, performancePdf, positionPdf, realizedPdf, unrealizedPdf } from "../support/ndex-pdf";
import { fire } from "../support/mini-dom";
import { plainUi, startApp } from "../support/pages";
import { full } from "../support/plan";
import { activity, holdings, positions, sales } from "../support/scenario";
vi.mock("@wealthfolio/ui", () => plainUi());
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); });
afterEach(() => { vi.useRealTimers(); });

const RETURNS = "Your portfolio, after fees";
const report = async () => new Uint8Array(await activityPdf(activity()));
const imported = async () => {
  const host = await household({ plan: false });
  vi.setSystemTime(new Date(NOW.getTime() + 60_000));
  const app = await startApp(host);
  await app.open("ndex-importer");
  return { host, app };
};
const updated = async () => {
  const { host, app } = await imported();
  await app.press("Update prices and results");
  await app.until(() => app.active("Update again"));
  return { host, app };
};
/** Holds back the prices, as a slow Wealthfolio does. */
const slow = (host: FakeHost) => {
  const { getHistory } = host.quotes;
  let release = () => {};
  const gate = new Promise<void>((done) => { release = done; });
  host.quotes.getHistory = async (id) => { await gate; return getHistory(id); };
  return () => { host.quotes.getHistory = getHistory; release(); };
};

describe("work that goes on while another page is open", () => {
  it("imports, updates and fills in the performance page", async () => {
    const app = await startApp(emptyHost());
    await app.open("ndex-importer");
    app.drop(await report());
    await app.press(/^Import 34 activities/);
    await app.open("ndex-performance");
    await app.until(() => app.text().includes(RETURNS));
    expect(app.active("Calculate again")).toBe(true);
    await app.open("ndex-importer");
    expect(app.text()).toContain("Import complete");
    expect(app.text()).toContain("This update");
  });

  it("keeps every other operation waiting, on all pages", async () => {
    const { host, app } = await imported();
    await app.open("ndex-performance");
    const release = slow(host);
    await app.press("Calculate");
    for (const page of ["ndex-importer", "ndex-retirement", "ndex-performance"] as const) {
      await app.open(page);
      expect(app.text()).toContain("Reading prices");
      for (const label of ["Choose files", "Update prices and results", "Compare with NDEX", "Undo", "Save and calculate", "Calculate"])
        expect([page, label, app.active(label)]).toEqual([page, label, false]);
    }
    release();
    await app.until(() => app.text().includes(RETURNS));
    await app.open("ndex-importer");
    await app.until(() => app.active("Undo") && app.active("Update prices and results"));
  });

  it("shows on the open page when it ends", async () => {
    const { host, app } = await imported();
    const release = slow(host);
    await app.press("Update prices and results");
    await app.open("ndex-performance");
    expect(app.text()).not.toContain(RETURNS);
    release();
    await app.until(() => app.text().includes(RETURNS));
    expect(await listUpdates(host)).toHaveLength(1);
  });
});

it("shows what is in each portfolio, and adds, edits, copies and deletes your own", async () => {
  const { host, app } = await updated();
  await app.open("ndex-performance");
  expect(app.text()).toContain("Boring TFSA (10 holdings)");
  expect(app.button("Edit")).toBeUndefined();
  const stored = async () => (await readSettings(host)).portfolios.map((p) => [p.name, p.weights.map((w) => `${w.ticker} ${w.pct}`).join()]);

  await app.press("Add a portfolio");
  expect(app.active("Save portfolio")).toBe(false);
  app.type("Portfolio name", "Old advisor");
  app.type("Portfolio holdings", "GLD 40\nXIC.TO 50");
  await app.until(() => app.text().includes("The percentages add up to 90, not 100."));
  expect(app.active("Save portfolio")).toBe(false);
  // What was typed survives a look at another page.
  await app.open("ndex-importer");
  await app.open("ndex-performance");
  app.type("Portfolio holdings", "GLD 40\nXIC.TO 60");
  await app.press("Save portfolio");
  await app.until(() => app.text().includes("Old advisor (2 holdings)") && app.active("Calculate again"));
  expect(await stored()).toEqual([["Old advisor", "GLD 40,XIC.TO 60"]]);

  await app.press("Edit");
  app.type("Portfolio holdings", "GLD 100");
  await app.press("Save portfolio");
  await app.until(() => app.text().includes("Old advisor (1 holding)") && app.active("Calculate again"));
  // The other settings must not bring back an older list, nor the list older settings.
  await app.press("Every quarter");
  await app.press("Save and recalculate");
  await app.until(() => app.active("Calculate again"));
  expect(await stored()).toEqual([["Old advisor", "GLD 100"]]);

  await app.press("Copy");
  await app.press("Save portfolio");
  await app.until(() => app.text().includes("S&P 500 (VFV), copy (1 holding)") && app.active("Calculate again"));
  await app.press("Delete");
  await app.press("Delete portfolio");
  await app.until(() => !app.text().includes("Old advisor") && app.active("Calculate again"));
  expect(await stored()).toEqual([["S&P 500 (VFV), copy", "VFV.TO 100"]]);
  expect((await readSettings(host)).rebalancing).toBe("quarterly");
});

it("opens each page at its top, but leaves one where you were when you come back to it", async () => {
  const { app } = await imported();
  window.scrollTo(0, 400);
  await app.open("ndex-importer");
  expect(window.scrollY).toBe(400);
  for (const page of ["ndex-performance", "ndex-retirement", "ndex-importer"] as const) {
    await app.open(page);
    expect([page, window.scrollY]).toEqual([page, 0]);
    window.scrollTo(0, 400);
  }
});

describe("figures that no longer belong to what is imported", () => {
  it("leave the performance page when the import is undone", async () => {
    const { host, app } = await updated();
    await app.press("Undo");
    await app.press("Undo import");
    await app.until(() => app.text().includes("Import undone"));
    expect(host.rows).toEqual([]);
    await app.open("ndex-performance");
    expect(app.text()).not.toContain(RETURNS);
  });

  it("leave it when an import fails, and come back with a warning", async () => {
    const { host, app } = await updated();
    // As if an earlier report had shown one purchase with other rows, so that this one replaces it.
    const buy = host.rows.find((r) => r.activityType === "BUY" && r.assetSymbol === "ZCS")!;
    buy.metadata = structuredClone(buy.metadata);
    const { sources } = (buy.metadata as any).addons["ndex-importer"];
    sources.push({ ...sources[0], id: "gone" });
    host.failNextImport = true;
    app.drop(await report());
    await app.press("Import 1 activity");
    await app.until(() => app.text().includes("The import did not finish"));
    expect(app.active("Update prices and results")).toBe(false);
    await app.open("ndex-performance");
    expect(app.text()).not.toContain(RETURNS);
    await app.press("Calculate");
    await app.until(() => app.text().includes(RETURNS));
    expect(app.text()).toContain("An import is not finished, so these figures may be incomplete");
  });

  it("cannot be saved for an assistant once the plan has changed", async () => {
    const { host, app } = await updated();
    expect(app.text()).toContain("The retirement page still needs some facts from you");
    await app.open("ndex-retirement");
    await app.until(() => app.input("Birth month"));
    const owners = Object.fromEntries(host.accountRows.map((a, i) => [a.id, a.group === "Non-registered" ? "HoldCo" : i % 2 ? "Spouse" : "Personal"])) as never;
    app.loadPlan(JSON.stringify(full({ owners })));
    await app.press("Save and calculate");
    await app.until(() => app.text().includes("Accounts at Wealthfolio's values"));
    await app.open("ndex-importer");
    expect(app.text()).toContain("Your plan or the benchmarks changed since the last update.");
    expect(app.button("Save analytics file")).toBeUndefined();
    await app.press("Update prices and results");
    await app.press("Save analytics file");
    await app.until(() => host.saved.length);
    expect(JSON.parse(host.saved[0]!.content)).toMatchObject({ plan: { birthMonth: full().birthMonth }, planMissing: [] });
    expect(app.text()).not.toContain("changed since the last update");
  });
});

describe("the retirement form", () => {
  const retirement = async (host?: FakeHost) => {
    const app = await startApp(host ?? await household({ plan: false }));
    await app.open("ndex-retirement");
    await app.until(() => app.input("Birth month"));
    return app;
  };

  it("offers a house you added in Wealthfolio when you come back", async () => {
    const host = await household({ plan: false });
    const app = await retirement(host);
    expect(app.text()).not.toContain("from Wealthfolio");
    host.others = [{ id: "h", kind: "PROPERTY", name: "Home", currency: "CAD", marketValue: "810000", valuationDate: "2030-03-01T00:00:00Z" }] as never;
    await app.open("ndex-retirement");
    await app.until(() => app.text().includes("Use Home from Wealthfolio"));
  });

  it("shows what you saved, also when you leave and come back while it is saved", async () => {
    const host = await household({ plan: false });
    const app = await retirement(host);
    app.type("Birth month", "1970-06");
    const { set } = host.storage;
    host.storage.set = async (k, v) => { await app.settle(60); await set(k, v); };
    // A read that began before the save must not end after it with the old plan.
    const { getLatestValuations } = host.portfolio;
    let reads = 0;
    host.portfolio.getLatestValuations = async (ids) => { if (!reads++) await app.settle(150); return getLatestValuations(ids); };
    await app.press("Save and calculate");
    await app.open("ndex-retirement");
    await app.settle(500);
    expect(app.input("Birth month").value).toBe("1970-06");
    expect(app.text()).not.toContain("unsaved");
  });

  it("keeps what you typed while you look something up on another page", async () => {
    const app = await retirement();
    app.type("Birth month", "1970-06");
    app.type("House value", "800000");
    await app.open("ndex-performance");
    await app.open("ndex-retirement");
    await app.until(() => app.input("Birth month"));
    expect([app.input("Birth month").value, app.input("House value").value]).toEqual(["1970-06", "800,000"]);
    expect(app.text()).toContain("You have unsaved changes.");
    await app.press("Save and calculate");
    await app.until(() => app.input("Birth month").value === "1970-06" && !app.text().includes("unsaved"));
    expect(app.active("Save and calculate")).toBe(false);
  });

  it("says what is true about a file you loaded", async () => {
    const app = await retirement();
    app.loadPlan("not a plan");
    await app.until(() => app.text().includes("The file could not be read"));
    app.type("Birth month", "1970-06");
    await app.until(() => app.text().includes("You have unsaved changes."));
    app.loadPlan(JSON.stringify(full()));
    await app.until(() => app.text().includes("The file is loaded below. Check it, then save."));
    await app.press("Save and calculate");
    await app.until(() => !app.active("Save and calculate"));
    expect(app.text()).not.toContain("Check it, then save.");
  });
});

it("offers no page menu, where Reload would stop an import, except in a field and on selected text", async () => {
  const app = await startApp(await household({ plan: false }));
  await app.open("ndex-retirement");
  await app.until(() => app.input("Birth month"));
  const hidden = (at: Parameters<typeof fire>[0]) => fire(at, "contextmenu").defaultPrevented;
  expect([hidden(app.place), hidden(app.input("Birth month"))]).toEqual([true, false]);
  window.getSelection = () => ({ isCollapsed: false }) as never;
  expect(hidden(app.place)).toBe(false);
  window.getSelection = () => null;
  app.disable();
  expect(hidden(app.place)).toBe(false);
});

describe("the importer page", () => {
  it("lists the reports to export before the first import too", async () => {
    const app = await startApp(emptyHost());
    await app.open("ndex-importer");
    await app.until(() => app.text().includes("February 2030 is ready to import"));
    expect(app.text()).toContain("The day your accounts were opened to 2030-02-28");
    expect(app.text()).toContain("The month your accounts were opened to February 2030");
    expect(app.active("Update prices and results")).toBe(false);
  });

  it("offers no update while an import is unfinished", async () => {
    const host = await household({ plan: false });
    await leaveUnfinished(host);
    const app = await startApp(host);
    await app.open("ndex-importer");
    await app.until(() => app.text().includes("once the unfinished import below is finished or undone"));
    expect(app.active("Update prices and results")).toBe(false);
    expect(app.text()).not.toContain("is ready to import");
  });

  it("finishes an import that was cut off when you press the button again", async () => {
    const host = emptyHost();
    const { set } = host.storage;
    const { import: imports } = host.activities;
    host.activities.import = async (rows) => { const r = await imports(rows); host.storage.set = async () => { throw new Error("PROFILE_LOCKED"); }; return r; };
    const app = await startApp(host);
    await app.open("ndex-importer");
    app.drop(await report());
    await app.press(/^Import 34 activities/);
    await app.until(() => app.text().includes("PROFILE_LOCKED"));
    Object.assign(host.storage, { set });
    host.activities.import = imports;
    await app.press(/^Import 34 activities/);
    await app.until(() => app.text().includes("0 activities to import, 34 already imported, 34 still to check, from an unfinished import"));
    await app.press("Finish the import");
    await app.until(() => app.text().includes("0 activities imported, and 34 from an unfinished import are now checked"));
    expect([host.accountRows.length, host.rows.length]).toEqual([5, 34]);
  });

  it("does not offer to finish an import that also needs another report", async () => {
    const host = emptyHost();
    const both = [await report(), await performancePdf([["February 2030", "70,000", "0", "0", "0", "71,000", "1,000", "1.43%", "2.00%"]])] as const;
    await expect(importReports(dyingHost(host, "import", true).host, ...both)).rejects.toThrow("PROFILE_LOCKED");
    const app = await startApp(host);
    await app.open("ndex-importer");
    app.drop(both[0]);
    await app.press("Count these days as imported");
    await app.until(() => app.text().includes("An earlier import is still unfinished"));
    app.drop(both[0]);
    await app.until(() => app.text().includes("Nothing new to import"));
    expect(app.active("Nothing new to import")).toBe(false);
    await app.press("Cancel");
    app.drop(...both);
    await app.until(() => app.active("Finish the import"));
  });

  it("offers a report without anything new only as long as it covers later days", async () => {
    const host = emptyHost();
    await importReports(host, new Uint8Array(await activityPdf(activity({ end: "February 27, 2030", closingDate: "2030/02/27" }))));
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    const app = await startApp(host);
    await app.open("ndex-importer");
    app.drop(await report());
    await app.press("Count these days as imported");
    await app.until(() => app.text().includes("0 activities imported. Cash in every account matches NDEX") && app.active("Update again"));
    app.drop(await report());
    await app.until(() => app.text().includes("Nothing new to import"));
    expect(app.active("Nothing new to import")).toBe(false);
  });

  it("offers nothing but Cancel for a report that it refuses", async () => {
    const host = emptyHost();
    await importReports(host, await report());
    const app = await startApp(host);
    await app.open("ndex-importer");
    const late = await activityPdf(activity({ start: "February 1, 2030", openingDate: "2030/01/31", end: "March 31, 2030", closingDate: "2030/03/31" }));
    app.drop(await onePdf(late, await positionPdf("March 29, 2030", "1.4000", positions())));
    await app.until(() => app.text().includes("This cannot be imported yetThis report starts on 2030-02-01. Export it again from 2030-01-01"));
    expect(app.text()).toContain("ImportCancel");
    expect([app.active("Import"), app.active("Cancel")]).toEqual([false, true]);
    await app.press("Cancel");
    expect(app.text()).not.toContain("This cannot be imported yet");
  });

  it("uses the fees of an activity report that it leaves out, to explain NDEX's returns", async () => {
    const host = emptyHost();
    const old = await report();
    await importReports(host, await report());
    const app = await startApp(host);
    await app.open("ndex-importer");
    app.drop(old, await performancePdf([["January 2030", "70,000", "0", "0", "0", "70,000", "0", "0.00%", "2.00%"], ["February 2030", "70,000", "0", "0", "0", "71,000", "1,000", "1.43%", "2.00%"]], { ytd: "1.60%", begin: "70,000", end: "71,000" }));
    await app.until(() => app.text().includes("Returns reported by NDEX"));
    expect(app.text()).toContain("is older than one that you imported. Nothing is taken from it");
    expect(app.text()).not.toContain("Needs the activity report");
  });

  it("names a security that you still hold although NDEX does not list it", async () => {
    const host = emptyHost();
    await importReports(host, new Uint8Array(await report()), await positionPdf("February 28, 2030", "1.4000", positions()));
    const kept = host.rows.find((r) => r.assetSymbol === "ZCS" && r.activityType === "BUY")!;
    host.rows.push({ ...kept, id: "extra", assetSymbol: "XIN", assetId: "XIN|CAD", quantity: "5", amount: "0" });
    host.priceTable.set("XIN|CAD", host.priceTable.get("ZCS|CAD")!);
    const app = await startApp(host);
    await app.open("ndex-importer");
    await app.press("Compare with NDEX");
    await app.until(() => app.text().includes("rebuilt at NDEX's own prices"));
    expect(app.text()).toContain("It does not list XIN (Canada)");
  });

  it("shows the month that is due when you come back days later", async () => {
    const { app } = await imported();
    await app.until(() => app.text().includes("February 2030 is ready to import"));
    vi.setSystemTime(new Date("2030-04-02T15:00:00Z"));
    await app.open("ndex-importer");
    await app.until(() => app.text().includes("March 2030 is ready to import"));
    // From the first day of the first import, not from the last one that is covered.
    expect(app.text()).toContain("Client Activity Report2030-01-01 to 2030-03-29 or laterStart on the same day every time");
    expect(app.text()).toContain("Position reportAs of the last day of the activity report");
  });

  it("takes one PDF with several reports, and names those that it cannot use", async () => {
    const app = await startApp(emptyHost());
    await app.open("ndex-importer");
    app.drop(await onePdf(await otherPdf(), await report(), await realizedPdf(sales()), await unrealizedPdf(holdings())));
    await app.until(() => app.text().includes("Reports found"));
    expect(app.text()).toContain("Realized gains2030-01-01 to 2030-02-28a.pdfUnrealized gains2030-02-28a.pdfCharges and Compensation ReportNot useda.pdf, pages 1 to 3");
    expect(app.text()).toContain("Book cost");
    expect(app.text()).not.toContain("There is no book cost");
    await app.press(/^Import 34 activities/);
    await app.until(() => app.text().includes("Import complete"));
  });

  it("drops an error about the past imports once they can be read", async () => {
    const host = await household({ plan: false });
    const { get } = host.storage;
    host.storage.get = async () => { throw new Error("The request took too long"); };
    const app = await startApp(host);
    await app.open("ndex-importer");
    await app.until(() => app.text().includes("Past imports could not be read"));
    host.storage.get = get;
    await app.open("ndex-importer");
    await app.until(() => app.active("Undo"));
    expect(app.text()).not.toContain("could not be read");
  });
});
