/**
 * Read-only MCP server over the file the add-on saves. It opens that one file,
 * keeps nothing, writes nothing and uses no network.
 * Usage: node ndex-mcp.mjs <file or folder>
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { version } from "../../package.json";
import { readSnapshot, SNAPSHOT_NAME, type Snapshot } from "../analytics/snapshot";
import { benchmarkComparison, investmentReturns, portfolioSummary, retirementProjection, WHAT_IF, type Changes } from "./tools";

const MAX_BYTES = 5 * 1024 * 1024;
const PATTERN = /^ndex-analytics.*\.json$/;

/** Read again for every question, so that a new monthly file is picked up at once. In a folder, the newest one wins. */
export async function loadSnapshot(path: string): Promise<Snapshot> {
  const read = async (file: string) => {
    if ((await stat(file)).size > MAX_BYTES) throw new Error("The analytics file is too large to be one of ours");
    return readSnapshot(await readFile(file, "utf8"));
  };
  const info = await stat(path).catch((e: NodeJS.ErrnoException) => {
    throw new Error(e.code === "ENOENT" ? `No analytics file yet. In Wealthfolio, open NDEX Importer, run the monthly update and save ${SNAPSHOT_NAME}` : `The analytics file could not be opened (${e.code ?? e.message})`);
  });
  if (!info.isDirectory()) return read(path);
  // Browsers save a second copy as "ndex-analytics (1).json".
  const found = (await Promise.all((await readdir(path)).filter((f) => PATTERN.test(f)).map((f) => read(join(path, f)).catch(() => null)))).filter((s) => s !== null);
  if (!found.length) throw new Error(`No readable analytics file in that folder. In Wealthfolio, open NDEX Importer, run the monthly update and save ${SNAPSHOT_NAME} there`);
  return found.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]!;
}

export function createServer(path: string, clock = () => new Date()): McpServer {
  const server = new McpServer({ name: "ndex-analytics", version }, {
    instructions: "Read-only analytics of the user's household investments, from the last monthly update they saved. Amounts are CAD. "
      + "Always say which date the figures are for, and pass on the notes that matter. For individual holdings or transactions, use Wealthfolio's own MCP server.",
  });
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const answer = async (work: (s: Snapshot) => object) => ({ content: [{ type: "text" as const, text: JSON.stringify(work(await loadSnapshot(path))) }] });

  server.registerTool("portfolio_summary", {
    title: "Portfolio summary", annotations, inputSchema: z.strictObject({}),
    description: "Investment value, change since the last update, returns, fees, accounts by owner and type, net worth, and whether the last monthly update had problems. Start here.",
  }, () => answer((s) => portfolioSummary(s, clock())));

  server.registerTool("investment_returns", {
    title: "Investment returns", annotations,
    inputSchema: z.strictObject({ by: z.enum(["year", "quarter", "month", "rolling"]).default("year").describe("How to group returns. \"rolling\" gives 12-month returns") }),
    description: "Time-weighted and money-weighted returns, drawdown, volatility, yearly deposits, gains and fees, and how each figure compares with what the advisor's NDEX reports print.",
  }, ({ by }) => answer((s) => investmentReturns(s, by, clock())));

  server.registerTool("benchmark_comparison", {
    title: "Benchmark comparison", annotations,
    inputSchema: z.strictObject({ includeHistory: z.boolean().default(false).describe("Also return the value of each at every month-end") }),
    description: "What the same deposits and withdrawals would be worth in VFV, XIC, XEQT, half XEQT and half XIC, gold, a stock and bond mix, or the user's \"Boring TFSA\" portfolio (equal weights, or risk-balanced), or in portfolios the user entered, compared with the actual portfolio.",
  }, ({ includeHistory }) => answer((s) => benchmarkComparison(s, includeHistory, clock())));

  const changes = z.strictObject(Object.fromEntries(Object.entries(WHAT_IF).map(([k, text]) =>
    [k, (k === "spendingMode" ? z.enum(["amount", "rate"]) : z.union([z.string().max(40), z.number()])).optional().describe(text)])));
  server.registerTool("retirement_projection", {
    title: "Retirement projection", annotations,
    inputSchema: z.strictObject({ changes: changes.default({}).describe("Assumptions to try, next to the saved plan. Leave empty for the saved plan alone") }),
    description: "Projects the user's saved retirement plan: how long the money lasts, affordable spending, stress tests, milestones, mortgage and pensions. Can try other assumptions without saving them.",
  }, ({ changes: c }) => answer((s) => retirementProjection(s, c as Changes, clock())));
  return server;
}

if (process.env.NDEX_MCP_TEST !== "1") {
  const path = process.argv[2];
  if (!path) {
    console.error(`Usage: node ndex-mcp.mjs <${SNAPSHOT_NAME} or the folder it is in>`);
    process.exit(1);
  }
  await createServer(resolve(path)).connect(new StdioServerTransport());
}
