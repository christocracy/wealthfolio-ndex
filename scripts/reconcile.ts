/**
 * Reconciles NDEX reports from the command line. Reads files; changes nothing.
 * Prints counts only, unless --details is given.
 * Usage: pnpm reconcile <folder or PDF>... [--details]
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { parseDocument } from "../src/ingestion/parse-document";
import type { ParsedDocument } from "../src/ingestion/types";
import { planImport } from "../src/persistence/import-service";
import { count } from "../src/words";
import { FakeHost } from "../tests/support/fake-host";

const args = process.argv.slice(2).filter((a) => a !== "--");
const details = args.includes("--details");
const files = args.filter((a) => a !== "--details")
  .flatMap((p) => (statSync(p).isDirectory() ? readdirSync(p).filter((f) => /\.pdf$/i.test(f)).map((f) => join(p, f)) : [p]));
if (!files.length) {
  console.error("Usage: pnpm reconcile <folder or PDF>... [--details]");
  process.exit(2);
}

const documents: ParsedDocument[] = [];
for (const f of files) documents.push(await parseDocument(basename(f), new Uint8Array(readFileSync(f))));
// An empty in-memory Wealthfolio: the reports are checked as a first import.
const plan = await planImport(new FakeHost(), documents);

for (const [i, d] of documents.entries())
  console.log(`File ${i + 1} (${count(d.pageCount, "page")}): ${[...d.sections.map((s) => s.kind), ...d.unused.map((u) => `${u.title} (not used)`)].join(", ")}`);
if (plan.normalized) {
  const rows = plan.activity!.report.accounts.reduce((n, a) => n + a.rows.length, 0);
  console.log(`${rows} rows, ${plan.normalized.activities.length} activities, ${plan.normalized.unknown.length} unknown`);
}
for (const g of plan.reconciliation?.groups ?? []) {
  const exact = g.checks.filter((c) => c.exact).length;
  const failed = g.checks.filter((c) => !c.ok);
  // A difference in one that NDEX's optional reports give does not stop an import.
  console.log(`${!failed.length ? "ok  " : g.isAdvisory ? "note" : "FAIL"}  ${g.title}: ${exact} exact, ${g.checks.length - exact - failed.length} within rounding, ${failed.length} different`);
  if (details) for (const c of failed) console.log(`        ${c.label}: NDEX ${c.expected}, rebuilt ${c.actual}`);
}
for (const s of plan.reconciliation?.skipped ?? []) console.log(`skip  ${s}`);
for (const b of plan.blockers) console.log(`BLOCKED  ${b}`);
process.exit(plan.blockers.length ? 1 : 0);
