import { lineText, parseLongDate } from "./layout";
import type { ReportHeader, TextLine } from "./types";

export interface PageFrame {
  header: ReportHeader;
  footer: { page: number; of: number } | null;
  body: TextLine[];
}

const LONG = "[A-Za-z]+ \\d{1,2}, \\d{4}";

const WHO = /^FOR: (.+) \(#([^()]+)\)$/;
const PERIOD = new RegExp(`^(?:From ${LONG} to|As at) ${LONG}`);
/** Some reports print the advisor on the same line, in front of it. */
const CREATED = new RegExp(`(?:^| )Created on ${LONG}$`);

/** What tells one report in a file from the next. The title is null when the page does not have NDEX's title block. */
export function readIdentity(lines: TextLine[]): { title: string | null; period: string | null; footer: PageFrame["footer"] } {
  const block = lines.slice(0, 5).map(lineText);
  const isNdex = block.some((t) => WHO.test(t) || CREATED.test(t));
  return {
    title: isNdex ? block[0]! : null,
    period: block.flatMap((t) => PERIOD.exec(t) ?? [])[0] ?? null,
    footer: lines.map(footerOf).find((f) => f !== null) ?? null,
  };
}

function footerOf(line: TextLine): PageFrame["footer"] {
  const foot = line.y < 40 ? /^(\d+)\/(\d+)$/.exec(lineText(line)) : null;
  return foot && { page: Number(foot[1]), of: Number(foot[2]) };
}

/** Splits a page into its repeated title block, its footer and everything else. */
export function readFrame(lines: TextLine[], title: string, page: number): PageFrame {
  const header: ReportHeader = {
    title, householdName: null, householdId: null,
    periodStart: null, periodEnd: null, createdOn: null, currency: null,
  };
  let footer: PageFrame["footer"] = null;
  const body: TextLine[] = [];
  let inTitleBlock = true;

  for (const line of lines) {
    const text = lineText(line);
    if (inTitleBlock) {
      if (text.startsWith(title) || text === "(Process Date)") continue;
      const who = WHO.exec(text);
      if (who) {
        header.householdName = who[1]!;
        header.householdId = who[2]!;
        continue;
      }
      const range = new RegExp(`^From (${LONG}) to (${LONG})(?: (.*))?$`).exec(text);
      const asAt = new RegExp(`^As at (${LONG})(?: (.*))?$`).exec(text);
      if (range || asAt) {
        if (range) header.periodStart = parseLongDate(range[1]!, page);
        header.periodEnd = parseLongDate(range ? range[2]! : asAt![1]!, page);
        const rest = (range ? range[3] : asAt![2]) ?? "";
        header.currency = /Currency: ([A-Z]{3})/.exec(rest)?.[1] ?? null;
        continue;
      }
      const created = new RegExp(`^Created on (${LONG})$`).exec(text);
      if (created) {
        header.createdOn = parseLongDate(created[1]!, page);
        inTitleBlock = false; // last line of the block
        continue;
      }
    }
    const foot = footerOf(line);
    if (foot) {
      footer = foot;
      continue;
    }
    body.push(line);
  }
  return { header, footer, body };
}
