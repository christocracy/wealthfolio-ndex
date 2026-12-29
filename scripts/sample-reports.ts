/**
 * Writes PDFs for an invented household, to try the add-on without real data.
 * Usage: pnpm sample <folder> [year]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { activityPdf, onePdf, performancePdf, positionPdf, realizedPdf, unrealizedPdf } from "../tests/support/ndex-pdf";
import { activity, holdings, inYear, positions, sales } from "../tests/support/scenario";

const dir = resolve(process.argv[2] ?? "data/sample");
const year = Number(process.argv[3] ?? new Date().getFullYear() - 1);

mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "sample-activity.pdf"), await activityPdf(inYear(year, activity())));
writeFileSync(join(dir, "sample-positions.pdf"), await positionPdf(`February 28, ${year}`, "1.40000", positions()));
writeFileSync(join(dir, "sample-performance.pdf"), await performancePdf([
  [`January ${year}`, "0", "77,300", "0", "77,300", "78,100", "800", "1.04%", "1.00%"],
  [`February ${year}`, "78,100", "0", "-4,900", "-4,900", "73,000", "-200", "-0.26%", "2.00%"],
], { ytd: "0.90%", begin: "0", end: "73,000" }, year));
// These two show the cost of transfers. NDEX can print them into one file.
writeFileSync(join(dir, "sample-gains.pdf"), await onePdf(await realizedPdf(inYear(year, sales()), `From January 1, ${year} to February 28, ${year}`), await unrealizedPdf(holdings(), `February 28, ${year}`)));
console.log(`Wrote 4 sample files for ${year} to ${dir}`);
