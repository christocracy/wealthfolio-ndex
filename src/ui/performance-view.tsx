import {
  Alert, AlertDescription, Button, Checkbox, Input,
} from "@wealthfolio/ui";
import { useState } from "react";
import { gapWarning, type Measures, type PerformanceResult } from "../persistence/performance-service";
import { settingsProblem, type BenchmarkSettings, type Rebalancing } from "../performance/benchmark";
import { dollars, figure, pct, signed } from "./format";
import { Details, Grid, Section } from "./layout";
import { CHART_COLORS, LineChart, type Line } from "./line-chart";
import { Portfolios, type SettingsChange } from "./portfolios";
import { PriceProblems } from "./valuation-view";

const REBALANCING: Record<Rebalancing, string> = { none: "Never", annual: "Every year", quarterly: "Every quarter" };
const RANGES = [["6 months", 6], ["1 year", 12], ["All", 0]] as const;

export function PerformanceView({ result: r, busy, onSettings }: {
  result: PerformanceResult; busy: boolean; onSettings: (change: SettingsChange) => void;
}) {
  return (
    <>
      {[...r.warnings, ...gapWarning(r.gaps)].map((w) => <Alert key={w}><AlertDescription>{w}.</AlertDescription></Alert>)}
      {r.priceProblems.length > 0 && <PriceProblems checks={r.priceProblems} />}
      <Benchmarks result={r} />
      <Portfolios result={r} busy={busy} onChange={onSettings} />
      <Settings current={r.settings} busy={busy} onSave={onSettings} />
      <NdexCheck result={r} />
      <Fees result={r} />
      <Section title="Returns by period" text="After fees. Periods at either end may be partial.">
        <div className="grid gap-4 md:grid-cols-3">
          {([["Year", r.returns.year], ["Quarter", r.returns.quarter], ["12 months to", r.returns.rolling]] as const).filter(([, list]) => list.length).map(([name, list]) => (
            <Grid key={name} head={[name, "Return"]} rows={list.map((x) => [x.period, pct(x.pct)])} />
          ))}
        </div>
      </Section>
      <Method result={r} />
    </>
  );
}

function Benchmarks({ result: r }: { result: PerformanceResult }) {
  // A benchmark keeps its colour while others come and go.
  const [picked, setShown] = useState<(string | null)[]>(["sp500", "balanced", "boring"]);
  // One that was deleted, or has no figures, must not take up a place.
  const shown = picked.map((id) => (r.benchmarks.some((b) => b.id === id && b.measures) ? id : null));
  const [months, setMonths] = useState(0);
  const toggle = (id: string) => {
    const free = shown.indexOf(null);
    setShown(shown.includes(id) ? shown.map((x) => (x === id ? null : x)) : shown.map((x, i) => (i === free ? id : x)));
  };
  const full = !shown.includes(null);

  const firstDay = (n: number) => {
    const since = new Date(`${r.to}T00:00:00Z`);
    since.setUTCMonth(since.getUTCMonth() - n);
    return n ? r.dates.findIndex((d) => d >= since.toISOString().slice(0, 10)) : 0;
  };
  const begin = firstDay(months);
  // A range as long as the history would only repeat "All".
  const ranges = RANGES.filter(([, n]) => !n || firstDay(n) > 0);
  const lines: Line[] = [
    { id: "own", name: "Your portfolio", values: r.values, color: "--ndex-own" },
    ...shown.flatMap((id, i) => {
      const b = r.benchmarks.find((x) => x.id === id && x.measures);
      return b ? [{ id: b.id, name: b.name, values: b.values, color: CHART_COLORS[i]! }] : [];
    }),
    { id: "invested", name: "Net money put in", values: r.invested, color: "--ndex-muted", dashed: true },
  ].map((l) => ({ ...l, values: l.values.slice(begin) }));

  const cells = (m: Measures, ahead: string | null) => [
    dollars(m.finalValue), ahead ? signed(dollars(ahead)) : "–", pct(m.twr), pct(m.twrAnnual), pct(m.xirr),
    <span key="d" title={`${m.drawdown.peak} to ${m.drawdown.trough}`}>{pct(m.drawdown.pct)}</span>, pct(m.volatility),
  ];
  return (
    <Section title="The same money elsewhere"
      text={`What you would have on ${r.to} if every deposit, transfer and withdrawal since ${r.from} had gone into another portfolio on the same day. In Canadian dollars.`}>
      <Grid head={["Portfolio", "Worth", "Compared with yours", "Time-weighted, in total", "Time-weighted, per year", "Money-weighted, per year", "Largest fall", "Volatility"]}
        rows={[
          [<strong key="n">Your portfolio, after fees</strong>, ...cells(r.own, null)],
          ...r.benchmarks.map((b) => {
            const on = shown.includes(b.id);
            const name = (
              <label key="n" className="flex items-center gap-2">
                <Checkbox checked={on} disabled={!b.measures || (full && !on)} onCheckedChange={() => toggle(b.id)} aria-label={`Show ${b.name} on the chart`} />
                {b.name}
              </label>
            );
            return b.measures ? [name, ...cells(b.measures, b.ahead)] : [name, <span key="p" className="text-muted-foreground">{b.problem}</span>];
          }),
        ]} />
      <p className="text-muted-foreground text-sm">
        These portfolios are hypothetical, and most were picked knowing how markets turned out. They pay no commissions, advice fees or tax, and
        most hold only stocks, so compare their falls and volatility with yours too. Tick up to three to see them on the chart.
      </p>
      {ranges.length > 1 && <div className="flex gap-2">
        {ranges.map(([name, n]) => (
          <Button key={name} size="sm" variant={months === n ? "default" : "outline"} aria-pressed={months === n} onClick={() => setMonths(n)}>{name}</Button>
        ))}
      </div>}
      <LineChart dates={r.dates.slice(begin)} lines={lines} label="Value of your portfolio and the chosen benchmarks over time. The final values are in the table above." />
    </Section>
  );
}

function Settings({ current, busy, onSave }: { current: BenchmarkSettings; busy: boolean; onSave: (change: SettingsChange) => void }) {
  const [draft, setDraft] = useState(current);
  const problem = settingsProblem(draft);
  const ticker = (key: "equity" | "bond", label: string) => (
    <label className="space-y-1 text-sm">
      <span>{label}</span>
      <Input value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value.trim().toUpperCase() })} />
    </label>
  );
  return (
    <Details title="Change the mix and the rebalancing">
      <div className="space-y-1 text-sm">
        <p>Bring portfolios with several holdings back to their target shares</p>
        <div className="flex gap-2">
          {(Object.keys(REBALANCING) as Rebalancing[]).map((k) => (
            <Button key={k} size="sm" variant={draft.rebalancing === k ? "default" : "outline"} aria-pressed={draft.rebalancing === k}
              onClick={() => setDraft({ ...draft, rebalancing: k })}>{REBALANCING[k]}</Button>
          ))}
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        {ticker("equity", "Stocks in the mixed portfolio")}
        {ticker("bond", "Bonds in the mixed portfolio")}
        <label className="space-y-1 text-sm">
          <span>Share of stocks, in percent</span>
          <Input inputMode="decimal" value={draft.equityPct} onChange={(e) => setDraft({ ...draft, equityPct: e.target.value.trim() })} />
        </label>
      </div>
      {problem && <p role="alert" className="text-destructive text-sm">{problem}.</p>}
      <Button variant="outline" disabled={busy || problem !== null} onClick={() => onSave((now) => ({ ...now, rebalancing: draft.rebalancing, equity: draft.equity, bond: draft.bond, equityPct: draft.equityPct }))}>Save and recalculate</Button>
    </Details>
  );
}

function NdexCheck({ result: r }: { result: PerformanceResult }) {
  if (!r.months.length) return null;
  return (
    <Section title="Checked against NDEX"
      text={`NDEX prints monthly returns after fees${r.periods.length ? ", and a summary before fees" : ""}. The calculated ones come from your transactions and daily prices.`}>
      {r.periods.length > 0 && (
        <Grid head={["Period", "NDEX after fees", "Calculated after fees", "NDEX before fees", "Calculated before fees", "NDEX's method, before fees"]}
          rows={r.periods.map((p) => [
            <span key="l" title={`${p.firstMonth} to ${p.lastMonth}`}>{p.label}</span>,
            pct(p.ndexAfterFees), pct(p.ownAfterFees), pct(p.ndexBeforeFees), pct(p.ownBeforeFees), pct(p.methodBeforeFees),
          ])} />
      )}
      {r.periods.some((p) => p.ndexAfterFees === null) && (
        <p className="text-muted-foreground text-sm">A dash means that no return report covers the whole period. To fill it, import one that does.</p>
      )}
      <Details title="Month by month">
        <Grid head={["Month", "NDEX", "Calculated", "Difference", "NDEX's method"]}
          rows={r.months.map((m) => [m.month, pct(m.ndex), pct(m.own), m.difference ? signed(figure(m.difference)) : "–", pct(m.method)])} />
        <p className="text-muted-foreground text-sm">
          "NDEX's method" repeats NDEX's formula with its own month-end values and your imported cash flows. Where it matches, the remaining difference comes from prices.
        </p>
      </Details>
    </Section>
  );
}

function Fees({ result: r }: { result: PerformanceResult }) {
  return (
    <Section title="Money in, money out and fees"
      text={`Fees and their sales tax cost ${r.feeRate}% of the portfolio per year, and took ${r.feeDrag} percentage points off the return since ${r.from}.`}>
      <Grid head={["Year", ...r.years.map((y) => y.year)]}
        rows={([
          ["Value at the start", (y) => y.opening], ["Cash in", (y) => y.cashIn], ["Cash out", (y) => y.cashOut], ["Securities transferred, net", (y) => y.securities],
          ["Gain after fees", (y) => y.gain], ["Value at the end", (y) => y.closing],
          ["Management fees", (y) => y.fees.management], ["Custody fees", (y) => y.fees.custody], ["Withdrawal fees", (y) => y.fees.service],
          ["GST and QST on fees", (y) => y.fees.salesTax], ["Total fees", (y) => y.feesTotal],
        ] as [string, (y: PerformanceResult["years"][number]) => string][]).map(([name, of]) => {
          const strong = name === "Gain after fees" || name === "Total fees";
          return [strong ? <strong key="n">{name}</strong> : name, ...r.years.map((y) => dollars(of(y)))];
        })} />
      <p className="text-muted-foreground text-sm">
        Trading commissions are inside NDEX's trade amounts, and the funds' own fees are inside their prices. Both already lower your return, but are not listed here.
      </p>
    </Section>
  );
}

const Method = ({ result: r }: { result: PerformanceResult }) => (
  <Details title="How these figures are calculated">
    <ul className="list-disc space-y-1 text-sm" style={{ paddingLeft: 20 }}>
      <li>Every trading day is valued from your transactions at closing prices. US dollars are converted at the {r.rateSource === "Wealthfolio" ? "rate Wealthfolio holds" : `${r.rateSource} rate`}.</li>
      <li>The time-weighted return links daily returns, so the size of your deposits does not affect it. The money-weighted return (XIRR) does reflect when money came and went.</li>
      <li>Yearly rates are shown only once there is a full year to measure.</li>
      <li>Only money or securities crossing the household boundary count as deposits and withdrawals. They count from the close of that day. Securities count at market value.</li>
      <li>"After fees" leaves fees and their sales tax in as a cost. "Before fees" adds them back on the day they were charged.</li>
      <li>NDEX calls its return time-weighted, but its figures match a monthly estimate (Modified Dietz) and not daily values.</li>
      <li>Benchmarks reinvest dividends on the day they go ex-dividend, trade at each day's close, and use nothing from later days.</li>
      <li>Volatility is the yearly standard deviation of daily returns.</li>
    </ul>
  </Details>
);
