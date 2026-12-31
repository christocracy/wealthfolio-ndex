import { Alert, AlertDescription } from "@wealthfolio/ui";
import { gapWarning, type PerformanceResult } from "../persistence/performance-service";
import { dollars, figure, pct, signed } from "./format";
import { Details, Grid, Section } from "./layout";
import { PriceProblems } from "./valuation-view";

export function PerformanceView({ result: r }: { result: PerformanceResult }) {
  return (
    <>
      {[...r.warnings, ...gapWarning(r.gaps)].map((w) => <Alert key={w}><AlertDescription>{w}.</AlertDescription></Alert>)}
      {r.priceProblems.length > 0 && <PriceProblems checks={r.priceProblems} />}
      <NdexCheck result={r} />
      <Fees result={r} />
      <Method result={r} />
    </>
  );
}

function NdexCheck({ result: r }: { result: PerformanceResult }) {
  if (!r.months.length) return (
    <Section title="Checked against NDEX">
      <p className="text-muted-foreground text-sm">Import NDEX's monthly return report to see its returns beside the calculated ones.</p>
    </Section>
  );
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
    <Section title="Fees"
      text={`Fees and their sales tax cost ${r.feeRate}% of the portfolio per year, and took ${r.feeDrag} percentage points off the return since ${r.from}.`}>
      <Grid head={["Year", ...r.years.map((y) => y.year)]}
        rows={([
          ["Management fees", (y) => y.fees.management], ["Custody fees", (y) => y.fees.custody], ["Withdrawal fees", (y) => y.fees.service],
          ["GST and QST on fees", (y) => y.fees.salesTax], ["Total fees", (y) => y.feesTotal],
        ] as [string, (y: PerformanceResult["years"][number]) => string][]).map(([name, of]) =>
          [name === "Total fees" ? <strong key="n">{name}</strong> : name, ...r.years.map((y) => dollars(of(y)))])} />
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
      <li>The calculated return is time-weighted: it links daily returns, so the size of your deposits does not affect it.</li>
      <li>Only money or securities crossing the household boundary count as deposits and withdrawals. They count from the close of that day. Securities count at market value.</li>
      <li>"After fees" leaves fees and their sales tax in as a cost. "Before fees" adds them back on the day they were charged.</li>
      <li>NDEX calls its return time-weighted, but its figures match a monthly estimate (Modified Dietz) and not daily values.</li>
    </ul>
  </Details>
);
