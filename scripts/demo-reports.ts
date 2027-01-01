/**
 * Writes the two PDFs of an invented household for the README's screenshots: two years,
 * three accounts, four common ETFs at their real prices.
 * Usage: vite-node scripts/demo-reports.ts <folder> <folder with Yahoo charts, such as XIC.TO.json>
 */
import Decimal from "decimal.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lastDay } from "../src/workflow/schedule";
import { modifiedDietz, percent } from "../src/performance/returns";
import { activityPdf, CREATED, onePdf, performancePdf, positionPdf, realizedPdf, unrealizedPdf, type GainsAccount, type HoldingLine, type MonthSpec, type PositionLine, type Row, type SaleLine } from "../tests/support/ndex-pdf";

const [out, charts] = process.argv.slice(2) as [string, string];
const NAMES = { XIC: "ISHARES CORE S&P/TSX CAPPED", XEF: "ISHARES CORE MSCI EAFE IMI", VFV: "VANGUARD S&P 500 INDEX ETF", ZAG: "BMO AGGREGATE BD INDEX ETF" } as const;
type Symbol = keyof typeof NAMES;
const SYMBOLS = Object.keys(NAMES) as Symbol[];
const D = (v: Decimal.Value) => new Decimal(v);
const cents = (v: Decimal) => v.toDecimalPlaces(2);
const money = (v: Decimal) => v.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const whole = (v: number) => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const slash = (d: string) => d.replaceAll("-", "/");

interface Chart { timestamp: number[]; indicators: { quote: { close: (number | null)[] }[] }; events?: { dividends?: Record<string, { amount: number; date: number }> } }
const prices = new Map<Symbol, Map<string, Decimal>>();
const paid: { date: string; symbol: Symbol; each: Decimal }[] = [];
const dayOf = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
for (const s of SYMBOLS) {
  const c = (JSON.parse(readFileSync(join(charts, `${s}.TO.json`), "utf8")) as { chart: { result: [Chart] } }).chart.result[0];
  prices.set(s, new Map(c.timestamp.flatMap((t, i) => { const p = c.indicators.quote[0]!.close[i]; return p == null ? [] : [[dayOf(t), D(p).toDecimalPlaces(2)] as const]; })));
  for (const d of Object.values(c.events?.dividends ?? {})) paid.push({ date: dayOf(d.date), symbol: s, each: D(d.amount) });
}
const days = [...prices.get("XIC")!.keys()].filter((d) => SYMBOLS.every((s) => prices.get(s)!.has(d))).sort();
const last = days.at(-1)!;
const price = (s: Symbol, day: string) => prices.get(s)!.get(days.findLast((d) => d <= day)!)!;

interface Account { id: string; label: string; first: number; monthly: [code: string, text: string, amount: number]; yearly?: number; mix: Partial<Record<Symbol, number>> }
const ACCOUNTS: Account[] = [
  { id: "9ZZ1D", label: "Cash-D", first: 80_000, monthly: ["ETIN", "EFT", 1_000], mix: { XIC: 0.6, ZAG: 0.4 } },
  { id: "9ZZ1M", label: "RRSP-M", first: 150_000, monthly: ["CONT", "CONTRIBUTION", 1_500], mix: { XIC: 0.3, XEF: 0.25, VFV: 0.25, ZAG: 0.2 } },
  { id: "9ZZ1N", label: "TFSA-N", first: 60_000, monthly: ["", "", 0], yearly: 7_000, mix: { XIC: 0.4, VFV: 0.6 } },
];

const flows: { date: string; amount: Decimal }[] = [];
const held = ACCOUNTS.map((a) => {
  const rows: { at: string; row: Row }[] = [];
  const units = new Map<Symbol, number>(), book = new Map<Symbol, Decimal>();
  const history: { at: string; symbol: Symbol; units: number }[] = [];
  const sales: SaleLine[] = [];
  let cash = D(0), order = 100;
  const add = (trade: string, settle: string, symbol: string, text: string, code: string, quantity: string, amount: Decimal) => {
    cash = cash.plus(amount);
    rows.push({ at: settle, row: [slash(trade), slash(settle), symbol, text, code, quantity, money(amount)] });
  };
  const inflow = (day: string, code: string, text: string, amount: number) => { add(day, day, "", text, code, "", D(amount)); flows.push({ date: day, amount: D(amount) }); };
  const trade = (i: number, s: Symbol, n: number) => {
    const [day, settle] = [days[i]!, days[i + 1]!];
    const gross = cents(price(s, day).times(Math.abs(n)));
    const had = units.get(s) ?? 0;
    if (n > 0) book.set(s, (book.get(s) ?? D(0)).plus(gross));
    else {
      const cost = cents(book.get(s)!.times(-n).div(had));
      book.set(s, book.get(s)!.minus(cost));
      sales.push([slash(settle), NAMES[s], whole(n), money(gross), "", money(cost)]);
    }
    units.set(s, had + n);
    history.push({ at: settle, symbol: s, units: n });
    add(day, settle, s, `${NAMES[s]} - @${a.id.slice(-1)}${++order} UNSOLICITED`, n > 0 ? "BUY" : "SELL", whole(n), n > 0 ? gross.neg() : gross);
  };
  const invest = (i: number) => {
    const spend = cash.minus(1_500); // Enough for a year of fees in an account without deposits.
    for (const s of SYMBOLS) if (a.mix[s]) { const n = spend.times(a.mix[s]!).div(price(s, days[i]!)).floor().toNumber(); if (n > 0) trade(i, s, n); }
  };
  const unitsOn = (s: Symbol, day: string) => history.filter((h) => h.symbol === s && h.at <= day).reduce((n, h) => n + h.units, 0);
  const valueOn = (day: string) => SYMBOLS.reduce((v, s) => v.plus(price(s, day).times(unitsOn(s, day))), D(0));

  const months = [...new Set(days.slice(1).map((d) => d.slice(0, 7)))];
  months.forEach((m, k) => {
    const first = days.findIndex((d) => d.startsWith(m));
    if (!k) inflow(days[first]!, "TFR-IN", "CASH TRANSFER", a.first);
    else {
      const before = months[k - 1]!;
      const fee = cents(valueOn(lastDay(before)).times("0.01").div(12));
      const text = `Advisor Fees ${new Date(`${before}-15`).toLocaleDateString("en-CA", { month: "short", timeZone: "UTC" }).slice(0, 3)} ${before.slice(0, 4)}`;
      for (const [code, rate] of [["E70", 1], ["GS4", 0.05], ["QS4", 0.09975]] as const) add(days[first]!, days[first]!, "", text, code, "", cents(fee.times(rate)).neg());
      if (a.monthly[2]) inflow(days[first + 2]!, a.monthly[0], a.monthly[1], a.monthly[2]);
    }
    if (a.yearly && m.endsWith("-01")) inflow(days[first + 2]!, "CONT", "CONTRIBUTION", a.yearly);
    for (const p of paid.filter((p) => p.date.startsWith(m)).sort((x, y) => x.date.localeCompare(y.date))) {
      // Paid to whoever held it the day before.
      const n = unitsOn(p.symbol, days.findLast((d) => d < p.date) ?? "");
      if (n) add(p.date, p.date, p.symbol, NAMES[p.symbol], "TXPDDV", "", cents(p.each.times(n)));
    }
    if (a.label === "RRSP-M" && m === "2026-06") trade(first + 3, "ZAG", -400);
    if (!k || a.monthly[2] || m.endsWith("-01")) invest(first + 5);
  });
  rows.sort((x, y) => x.at.localeCompare(y.at));
  const cashOn = (day: string) => rows.filter((r) => r.at <= day).reduce((s, r) => s.plus(r.row[6].replace(/,/g, "")), D(0));
  let left = D(0);
  for (const r of [...rows].sort((x, y) => x.row[0].localeCompare(y.row[0]))) if ((left = left.plus(r.row[6].replace(/,/g, ""))).lt(0)) throw new Error(`${a.id} is short of cash on ${r.row[0]}: ${money(left)}`);
  return { ...a, rows, units, book, sales, cash, valueOn, cashOn };
});

const long = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
Object.assign(CREATED, { on: "January 1, 2027", at: Date.UTC(2027, 0, 1, 14) });
const begin = days[1]!;
const activity = await activityPdf({ start: long(begin), end: long(last), openingDate: slash(days[0]!), closingDate: slash(last),
  accounts: held.map((a) => ({ id: a.id, label: a.label, currency: "CAD" as const, rows: a.rows.map((r) => r.row), opening: "0.00", closing: money(a.cash) })) });

const cash = held.reduce((s, a) => s.plus(a.cash), D(0));
const lines = SYMBOLS.map((s) => {
  const units = held.reduce((n, a) => n + (a.units.get(s) ?? 0), 0), book = held.reduce((b, a) => b.plus(a.book.get(s) ?? 0), D(0));
  return { s, units, book, market: cents(price(s, last).times(units)) };
});
const total = lines.reduce((v, l) => v.plus(l.market), cash), cost = lines.reduce((v, l) => v.plus(l.book), cash);
const line = (kind: PositionLine["kind"], description: string, book: Decimal, market: Decimal, rest: Partial<PositionLine> = {}): PositionLine =>
  ({ kind, description, weight: `${market.div(total).times(100).toFixed(1)}%`, book: money(book), market: money(market), gain: money(market.minus(book)), income: "0.00", ...rest });
const group = (name: string, symbols: Symbol[]): PositionLine[] => {
  const ls = lines.filter((l) => symbols.includes(l.s)), sum = (f: "book" | "market") => ls.reduce((v, l) => v.plus(l[f]), D(0));
  return [line("class", name, sum("book"), sum("market")), ...ls.map((l) => line("position", NAMES[l.s], l.book, l.market, { symbol: l.s, quantity: whole(l.units), cost: l.book.div(l.units).toFixed(4), price: price(l.s, last).toFixed(2) }))];
};
const position = await positionPdf(long(last), "1.37000", [line("class", "Cash Balance", cash, cash), line("cash", "Canadian Cash Balance", cash, cash),
  ...group("Bonds", ["ZAG"]), ...group("Stocks", ["XIC", "XEF", "VFV"]), line("total", "Totals (Including Cash Balance)", cost, total)]);

const period = `From ${long(begin)} to ${long(last)}`;
const sold: GainsAccount<SaleLine>[] = held.filter((a) => a.sales.length).map((a) => ({ id: a.id, label: a.label, lines: a.sales }));
const holdings: GainsAccount<HoldingLine>[] = held.map((a) => ({ id: a.id, label: a.label, lines: SYMBOLS.filter((s) => a.units.get(s)).map((s) =>
  [s, NAMES[s], whole(a.units.get(s)!), a.book.get(s)!.div(a.units.get(s)!).toFixed(4), money(a.book.get(s)!), money(cents(price(s, last).times(a.units.get(s)!)))]) }));

const valueOn = (day: string) => held.reduce((v, a) => v.plus(cents(a.valueOn(day))).plus(a.cashOn(day)), D(0));
let before = D(0);
const months = [...new Set(days.slice(1).map((d) => d.slice(0, 7)))].map((m): MonthSpec => {
  const own = flows.filter((f) => f.date.startsWith(m)), net = own.reduce((s, f) => s.plus(f.amount), D(0));
  const end = valueOn(lastDay(m)), change = end.minus(before).minus(net);
  const ror = modifiedDietz(m, before, change, own, net);
  const whole0 = (v: Decimal) => money(v).slice(0, -3);
  const row: MonthSpec = [new Date(`${m}-15`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }), whole0(before), whole0(net), "0", whole0(net), whole0(end), whole0(change), `${ror ? percent(ror) : "0.00"}%`, "1.00%"];
  before = end;
  return row;
});
const returns = await performancePdf(months, undefined, 2026, `From ${long(days[0]!)} to ${long(last)}`);

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "ndex-activity.pdf"), activity);
writeFileSync(join(out, "ndex-positions-gains-returns.pdf"), await onePdf(position, await realizedPdf(sold, period), await unrealizedPdf(holdings, long(last)), returns));
console.log(`Total ${money(total)}, cash ${money(cash)}, ${held.reduce((n, a) => n + a.rows.length, 0)} rows; first and last month:`, months[0], months.at(-1));
