/**
 * Writes PDFs for an invented household, to try the add-on without real data.
 * Usage: pnpm sample <folder> [year]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { activityPdf, performancePdf, positionPdf } from "../tests/support/ndex-pdf";
import { activity, positions } from "../tests/support/scenario";

const dir = resolve(process.argv[2] ?? "data/sample");
// Wealthfolio rejects dates in the future, so the tests' year 2030 is moved back.
const year = Number(process.argv[3] ?? new Date().getFullYear() - 1);
const shift = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value).replace(/2030/g, String(year)).replace(/2029/g, String(year - 1))) as T;

mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "sample-activity.pdf"), await activityPdf(shift(activity())));
writeFileSync(join(dir, "sample-positions.pdf"), await positionPdf(`February 28, ${year}`, "1.40000", positions()));
writeFileSync(join(dir, "sample-performance.pdf"), await performancePdf([
  [`January ${year}`, "0", "77,300", "0", "77,300", "78,100", "800", "1.04%", "1.00%"],
  [`February ${year}`, "78,100", "0", "-4,900", "-4,900", "73,000", "-200", "-0.26%", "2.00%"],
], { ytd: "0.90%", begin: "0", end: "73,000" }, year));
console.log(`Wrote 3 sample reports for ${year} to ${dir}`);
