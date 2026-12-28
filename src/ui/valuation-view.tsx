import {
  Alert, AlertDescription, AlertTitle, Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@wealthfolio/ui";
import { Fragment, useState } from "react";
import { securityLabel } from "../normalization/types";
import type { ValuationResult } from "../persistence/valuation-service";
import type { MonthEnd, MonthStatus } from "../valuation/month-end";
import { notListed, type PositionCheck } from "../valuation/position-check";
import type { PriceCheck } from "../valuation/price-check";
import { count, dollars, figure, NUMBER } from "./format";

const STATUS: Record<MonthStatus, { label: string; variant: "success" | "destructive" | "secondary" }> = {
  within: { label: "Within the day's prices", variant: "success" },
  outside: { label: "Outside the day's prices", variant: "destructive" },
  incomplete: { label: "Not compared", variant: "secondary" },
};

export function ValuationView({ result }: { result: ValuationResult }) {
  const [open, setOpen] = useState<string | null>(null);
  const within = result.months.filter((m) => m.status === "within").length;
  const problems = result.prices.filter((p) => p.status !== "agrees");
  return (
    <div className="space-y-4">
      {result.warnings.map((w) => <Alert key={w}><AlertDescription>{w}.</AlertDescription></Alert>)}
      {problems.length > 0 && <PriceProblems checks={problems} />}
      {result.position && <Position check={result.position} />}
      {result.months.length > 0 && (
        <>
          <p className="text-sm">
            {within} of {count(result.months.length, "month-end")} fall between the lowest and highest prices of the day.
            US dollars are converted at the {result.rateSource === "Wealthfolio" ? "rate Wealthfolio holds" : `${result.rateSource} rate`}.
          </p>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Month-end</TableHead>
                <TableHead style={NUMBER}>NDEX</TableHead>
                <TableHead style={NUMBER}>Rebuilt</TableHead>
                <TableHead style={NUMBER}>Difference</TableHead>
                <TableHead style={NUMBER}>%</TableHead>
                <TableHead style={NUMBER}>Shown by Wealthfolio</TableHead>
                <TableHead>Result</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.months.map((m) => (
                <Fragment key={m.period}>
                  <TableRow>
                    <TableCell>
                      <button type="button" className="underline" aria-expanded={open === m.period}
                        onClick={() => setOpen(open === m.period ? null : m.period)}>{m.date}</button>
                    </TableCell>
                    <TableCell style={NUMBER}>{dollars(m.reported)}</TableCell>
                    <TableCell style={NUMBER}>{m.rebuilt ? dollars(m.rebuilt) : "–"}</TableCell>
                    <TableCell style={NUMBER}>{m.difference ? dollars(m.difference) : "–"}</TableCell>
                    <TableCell style={NUMBER}>{m.differencePct ? figure(m.differencePct) : "–"}</TableCell>
                    <TableCell style={NUMBER} className="text-muted-foreground">{m.wealthfolio ? dollars(m.wealthfolio) : "–"}</TableCell>
                    <TableCell><Badge variant={STATUS[m.status].variant}>{STATUS[m.status].label}</Badge></TableCell>
                  </TableRow>
                  {open === m.period && <TableRow><TableCell colSpan={7}><Holdings month={m} /></TableCell></TableRow>}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        </>
      )}
    </div>
  );
}

export function PriceProblems({ checks }: { checks: PriceCheck[] }) {
  const wrong = checks.filter((c) => c.status === "disagrees");
  const none = checks.filter((c) => c.status === "no-price");
  return (
    <Alert variant="destructive">
      <AlertTitle>Some downloaded prices need attention</AlertTitle>
      <AlertDescription>
        {wrong.length > 0 && (
          <>
            <p>
              These prices do not match what you paid or received. The provider may have rescaled them for a split your
              reports do not show. Look up the split's exact date and ratio, then add it in Wealthfolio as a Split.
            </p>
            <ul className="list-disc" style={{ paddingLeft: 20 }}>
              {wrong.map((c) => (
                <li key={c.security}>
                  {securityLabel(c.security)}: {c.outsidePct}% outside the day's prices over {count(c.compared, "trade")}. Your price is about {c.typicalRatio} times the downloaded one.
                </li>
              ))}
            </ul>
          </>
        )}
        {none.length > 0 && (
          <p>No price on the days you traded: {none.map((c) => securityLabel(c.security)).join(", ")}. Check the exchange in Wealthfolio, or enter prices by hand.</p>
        )}
      </AlertDescription>
    </Alert>
  );
}

function Position({ check }: { check: PositionCheck }) {
  return (
    <details className="rounded-lg border p-4">
      <summary className="cursor-pointer font-medium">
        {check.date}: {figure(check.atReportPrices)} rebuilt at NDEX's own prices, {figure(check.reported)} reported{notListed(check)}
      </summary>
      <p className="text-muted-foreground my-2 text-sm">
        This is the one date NDEX prints its prices.
        {check.priceEffect && ` Market closing prices would add ${dollars(check.priceEffect)} to the total, so expect a gap of that order at the month-ends too.`}
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Security</TableHead><TableHead style={NUMBER}>NDEX price</TableHead>
            <TableHead style={NUMBER}>Market close</TableHead><TableHead style={NUMBER}>Effect in CAD</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {check.prices.map((p) => (
            <TableRow key={p.security}>
              <TableCell>{securityLabel(p.security)}</TableCell>
              <TableCell style={NUMBER}>{figure(p.reportedPrice)}</TableCell>
              <TableCell style={NUMBER}>{p.marketClose ? figure(p.marketClose) : "–"}</TableCell>
              <TableCell style={NUMBER}>{p.effect ? dollars(p.effect) : "–"}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </details>
  );
}

function Holdings({ month }: { month: MonthEnd }) {
  return (
    <div className="space-y-2">
      {month.missing.length > 0 && <p className="text-sm">Missing: {month.missing.join("; ")}.</p>}
      {month.low && month.high && (
        <p className="text-muted-foreground text-sm">Between {dollars(month.low)} and {dollars(month.high)} at that day's prices.</p>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Holding</TableHead><TableHead style={NUMBER}>Units</TableHead><TableHead style={NUMBER}>Price</TableHead>
            <TableHead>Price date</TableHead><TableHead style={NUMBER}>Rate</TableHead><TableHead style={NUMBER}>Value in CAD</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {month.holdings.map((h) => (
            <TableRow key={h.security}>
              <TableCell>{securityLabel(h.security)}</TableCell>
              <TableCell style={NUMBER}>{figure(h.units)}</TableCell>
              <TableCell style={NUMBER}>{figure(h.price)} {h.currency}</TableCell>
              <TableCell>{h.priceDate}</TableCell>
              <TableCell style={NUMBER}>{h.rate}</TableCell>
              <TableCell style={NUMBER}>{figure(h.value)}</TableCell>
            </TableRow>
          ))}
          {month.cash.map((c) => (
            <TableRow key={c.currency}>
              <TableCell>Cash {c.currency}</TableCell>
              <TableCell style={NUMBER}>{figure(c.amount)}</TableCell>
              <TableCell /><TableCell />
              <TableCell style={NUMBER}>{c.rate}</TableCell>
              <TableCell style={NUMBER}>{figure(c.value)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
