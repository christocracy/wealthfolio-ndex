import { lineText, parseLongDate } from "./layout";
import type { ReportHeader, TextLine } from "./types";

export interface PageFrame {
  header: ReportHeader;
  footer: { page: number; of: number } | null;
  body: TextLine[];
}

const LONG = "[A-Za-z]+ \\d{1,2}, \\d{4}";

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
      const who = /^FOR: (.+) \(#([\w-]+)\)$/.exec(text);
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
    const foot = /^(\d+)\/(\d+)$/.exec(text);
    if (foot && line.y < 40) {
      footer = { page: Number(foot[1]), of: Number(foot[2]) };
      continue;
    }
    body.push(line);
  }
  return { header, footer, body };
}
