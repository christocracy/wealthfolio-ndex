/** The built server, talked to as an assistant would: a separate process over stdio. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildSnapshot, readSnapshot, SNAPSHOT_NAME, type Snapshot } from "../../src/analytics/snapshot";
import { runUpdate, type UpdateResult } from "../../src/persistence/monthly-service";
import type { FakeHost } from "../support/fake-host";
import { FAST, household, NOW } from "../support/monthly";

const root = resolve(__dirname, "../..");
const dir = mkdtempSync(join(tmpdir(), "ndex-mcp-"));
const file = join(dir, SNAPSHOT_NAME);
const bundle = join(dir, "server.mjs");
let host: FakeHost;
let update: UpdateResult;
let snapshot: Snapshot;
let client: Client;
// The shape of an answer is what these tests check.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Answer = any;
const ask = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { text: string }[])[0]!.text;
  return { error: r.isError === true, text, data: (r.isError ? {} : JSON.parse(text)) as Answer };
};
const write = (s: unknown, name = SNAPSHOT_NAME) => writeFileSync(join(dir, name), typeof s === "string" ? s : JSON.stringify(s));

beforeAll(async () => {
  execFileSync(join(root, "node_modules/.bin/vite"), ["build", "--config", "vite.mcp.config.ts", "--outDir", dir, "--logLevel", "error"], { cwd: root });
  execFileSync("mv", [join(dir, "ndex-mcp.mjs"), bundle]);
  host = await household();
  update = await runUpdate(host, () => {}, NOW, FAST);
  snapshot = buildSnapshot(update);
  write(snapshot);
  client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [bundle, dir], cwd: tmpdir() }));
}, 60_000);
afterAll(async () => { await client?.close(); rmSync(dir, { recursive: true, force: true }); });

it("carries the same version as the add-on", () => {
  const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as { version: string };
  expect(client.getServerVersion()).toMatchObject({ name: "ndex-analytics", version: manifest.version });
});

describe("the analytics file", () => {
  it("holds no account, holding or transaction", () => {
    const text = JSON.stringify(snapshot);
    const h = update.household!;
    const securities = [...new Set(host.rows.map((r) => r.assetSymbol).filter(Boolean))];
    expect(securities.length).toBeGreaterThan(0);
    for (const secret of [...host.accountRows.flatMap((a) => [a.id, a.name, a.accountNumber!]), ...host.rows.map((r) => r.id), ...securities.map((s) => `"${s}"`)])
      expect(text, secret).not.toContain(secret);
    expect(h.accounts.length).toBeGreaterThan(1);
    expect(snapshot.plan).toMatchObject({ owners: {}, balances: [] });
  });
  it("names no account when facts are missing", async () => {
    const other = await household({ plan: false });
    const s = buildSnapshot(await runUpdate(other, () => {}, NOW, FAST));
    expect(s.plan).toBeNull();
    expect(s.planMissing[0]).toMatch(/^The owner of \d+ accounts$/);
    for (const a of other.accountRows) expect(JSON.stringify(s)).not.toContain(a.name);
  });
  it("refuses another file, another version, and an update without returns", () => {
    expect(() => readSnapshot("{}")).toThrow("not a file saved");
    expect(() => readSnapshot("null")).toThrow("not a file saved");
    expect(() => readSnapshot(JSON.stringify({ ...snapshot, version: 2 }))).toThrow("another version");
    expect(() => buildSnapshot({ ...update, performance: null })).toThrow("no returns");
  });
});

describe("the MCP server", () => {
  it("offers four tools and marks every one read-only", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["portfolio_summary", "investment_returns", "benchmark_comparison", "retirement_projection"]);
    for (const t of tools) expect(t.annotations, t.name).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
  });

  it("gives the same figures as the add-on, with their dates", async () => {
    const summary = (await ask("portfolio_summary")).data;
    expect(summary).toMatchObject({
      reportsThrough: update.performance!.to, currency: "CAD", investments: { value: update.performance!.own.finalValue }, netWorth: { total: update.retirement!.netWorth },
    });
    const returns = (await ask("investment_returns", { by: "month" })).data;
    expect(returns).toMatchObject({ measures: { twr: update.performance!.own.twr }, returnsAfterFees: { periods: update.performance!.returns.month } });
    const benchmarks = (await ask("benchmark_comparison", { includeHistory: true })).data;
    expect(benchmarks.benchmarks.map((b: { finalValueMinusActual: string }) => b.finalValueMinusActual)).toEqual(update.performance!.benchmarks.map((b) => b.ahead));
    expect(benchmarks.monthEnds.actual.at(-1)).toBe(update.performance!.own.finalValue);
    expect(benchmarks.notes.join()).toContain("hypothetical");
    const plan = (await ask("retirement_projection")).data;
    expect(plan.savedPlan).toMatchObject({ netWorthNow: update.retirement!.netWorth });
    expect(plan.savedPlan.scenarios.map((s: { affordableSpendingPerYear: string }) => s.affordableSpendingPerYear)).toEqual(update.retirement!.scenarios.map((s) => s.affordable));
    expect(plan.withChanges).toBeUndefined();
  });

  it("never tells anyone's birth month", async () => {
    for (const name of ["portfolio_summary", "investment_returns", "benchmark_comparison", "retirement_projection"]) {
      const { text } = await ask(name);
      expect(text).not.toContain("birthMonth");
      expect(text).not.toContain(update.household!.plan.birthMonth);
    }
    // The month of retirement, less the age, would be the birth month.
    expect((await ask("retirement_projection")).data.savedPlan.retirementYear).toMatch(/^\d{4}$/);
  });

  it("tries other assumptions without saving them", async () => {
    const before = readFileSync(file, "utf8");
    const r = (await ask("retirement_projection", { changes: { returnPct: 1, spendingBefore: "$90,000" } })).data;
    expect(r.withChanges.assumptions).toMatchObject({ returnPct: "1", spendingBefore: "90000" });
    expect(Number(r.withChanges.scenarios[0].affordableSpendingPerYear)).toBeLessThan(Number(r.savedPlan.scenarios[0].affordableSpendingPerYear));
    expect(readFileSync(file, "utf8")).toBe(before);
    expect((await ask("retirement_projection")).data.withChanges).toBeUndefined();
  });

  it("refuses unknown or impossible assumptions", async () => {
    for (const changes of [{ birthMonth: "1960-01" }, { owners: {} }, { returnPct: "abc" }, { retirementAge: 300 }, { spendingMode: "lots" }])
      expect((await ask("retirement_projection", { changes })).error, JSON.stringify(changes)).toBe(true);
    expect((await ask("investment_returns", { by: "decade" })).error).toBe(true);
    expect((await ask("portfolio_summary", { path: "/etc/hosts" })).error).toBe(true);
  });

  it("answers from the newest file in the folder, at once, and warns when it is old", async () => {
    write({ ...snapshot, createdAt: new Date(Date.now() - 60 * 86_400_000).toISOString() });
    expect((await ask("portfolio_summary")).data.warning).toContain("60 days ago");
    write({ ...snapshot, createdAt: new Date().toISOString(), through: "2031-01-31" }, "ndex-analytics (1).json");
    write("{ broken", "ndex-analytics (2).json");
    const fresh = (await ask("portfolio_summary")).data;
    expect(fresh.reportsThrough).toBe("2031-01-31");
    expect(fresh.warning).toBeUndefined();
    rmSync(join(dir, "ndex-analytics (1).json")); rmSync(join(dir, "ndex-analytics (2).json"));
  });

  it("explains a missing file, and works once it is there", async () => {
    rmSync(file);
    const r = await ask("portfolio_summary");
    expect(r).toMatchObject({ error: true, text: expect.stringContaining("run the monthly update") });
    write(snapshot);
    expect((await ask("portfolio_summary")).error).toBe(false);
  });

  it("writes nothing", async () => {
    const state = () => readdirSync(dir).map((f) => `${f} ${statSync(join(dir, f)).mtimeMs}`).join();
    const before = state();
    for (const name of ["portfolio_summary", "investment_returns", "benchmark_comparison", "retirement_projection"]) await ask(name);
    expect(state()).toBe(before);
    // The project's own code opens files for reading only and has no way out to the network.
    const sources = ["src/mcp/server.ts", "src/mcp/tools.ts", "src/analytics/snapshot.ts"].map((f) => readFileSync(join(root, f), "utf8")).join();
    expect(sources).not.toMatch(/writeFile|appendFile|unlink|rename|createWriteStream|fetch\(|node:https?|node:net|child_process/);
  });

  it("needs to be told where the file is", () => {
    const r = spawnSync(process.execPath, [bundle], { encoding: "utf8" });
    expect([r.status, r.stderr]).toEqual([1, expect.stringContaining("Usage")]);
  });
});
