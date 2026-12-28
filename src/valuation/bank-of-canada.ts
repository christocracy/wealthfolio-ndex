import Decimal from "decimal.js";
import type { Rate } from "./prices";

export const BANK_OF_CANADA_HOST = "www.bankofcanada.ca";

/** The Bank of Canada's daily US-dollar rate. The request holds two dates and nothing else. */
export const ratesUrl = (from: string, to: string): string =>
  `https://${BANK_OF_CANADA_HOST}/valet/observations/FXUSDCAD/json?start_date=${from}&end_date=${to}`;

export function readRates(body: string): Rate[] {
  const data = JSON.parse(body) as { observations?: { d: string; FXUSDCAD?: { v?: string } }[] };
  const rates = (data.observations ?? []).flatMap((o) => {
    const rate = o.FXUSDCAD?.v;
    return rate && /^\d{4}-\d{2}-\d{2}$/.test(o.d) && new Decimal(rate).gt(0) ? [{ date: o.d, rate }] : [];
  });
  if (!rates.length) throw new Error("The Bank of Canada returned no exchange rates");
  return rates.sort((a, b) => a.date.localeCompare(b.date));
}
