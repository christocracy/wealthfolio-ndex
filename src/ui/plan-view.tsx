import {
  Alert, AlertDescription, AlertTitle, Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@wealthfolio/ui";
import type { ReactNode } from "react";
import type { ActivityReport, Diagnostic, PerformanceReport, RorSummary } from "../ingestion/types";
import type { ImportPlan } from "../persistence/import-service";
import { compareReturns } from "../reconciliation/performance";
import { byType, count, NUMBER, period, REPORT_NAMES, typeName } from "./format";
import { ReconciliationView } from "./reconciliation-view";

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        {note && <p className="text-muted-foreground text-sm">{note}</p>}
      </div>
      {children}
    </section>
  );
}

export function PlanView({ plan }: { plan: ImportPlan }) {
  const sections = plan.documents.flatMap((d) => d.sections.map((section) => ({ d, section })));
  const unused = plan.documents.flatMap((d) => d.unused.map((report) => ({ d, report })));
  const monthly = sections.find((s) => s.section.kind === "performance")?.section as PerformanceReport | undefined;
  const summary = sections.find((s) => s.section.kind === "ror-summary")?.section as RorSummary | undefined;
  const activity = sections.find((s) => s.section.kind === "activity")?.section as ActivityReport | undefined;
  return (
    <div className="space-y-8">
      {plan.blockers.length > 0 && (
        <Alert variant="destructive">
          <AlertTitle>This cannot be imported yet</AlertTitle>
          <AlertDescription>
            <ul className="list-disc" style={{ paddingLeft: 20 }}>{plan.blockers.map((b) => <li key={b}>{b}</li>)}</ul>
          </AlertDescription>
        </Alert>
      )}

      <Section title="Reports found">
        <Table>
          <TableHeader><TableRow><TableHead>Report</TableHead><TableHead>Period</TableHead><TableHead>File</TableHead></TableRow></TableHeader>
          <TableBody>
            {sections.map(({ d, section }, i) => (
              <TableRow key={i}>
                <TableCell className="font-medium">{REPORT_NAMES[section.kind]}</TableCell>
                <TableCell>{period(section)}</TableCell>
                <TableCell className="text-muted-foreground">{d.fileName}</TableCell>
              </TableRow>
            ))}
            {unused.map(({ d, report }, i) => (
              <TableRow key={`unused-${i}`} className="text-muted-foreground">
                <TableCell>{report.title}</TableCell>
                <TableCell>Not used</TableCell>
                <TableCell>{d.fileName}, {report.firstPage === report.lastPage ? `page ${report.firstPage}` : `pages ${report.firstPage} to ${report.lastPage}`}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>

      {plan.reconciliation && (
        <Section title="Reconciliation" note="Every figure NDEX reports against the same figure rebuilt from its transactions.">
          <ReconciliationView result={plan.reconciliation} />
        </Section>
      )}

      {plan.activity && plan.normalized && <Changes plan={plan} report={plan.activity.report} />}
      <Notices diagnostics={plan.diagnostics} />
      {plan.normalized && plan.normalized.memos.length > 0 && <Memos plan={plan} />}
      {monthly && summary && <Returns monthly={monthly} summary={summary} activity={activity} />}
    </div>
  );
}

function Changes({ plan, report }: { plan: ImportPlan; report: ActivityReport }) {
  const rows = report.accounts.reduce((n, a) => n + a.rows.length, 0);
  const types = new Map<string, number>();
  const perAccount = new Map<string, number>();
  for (const a of plan.toCreate) {
    types.set(a.type, (types.get(a.type) ?? 0) + 1);
    perAccount.set(a.accountId, (perAccount.get(a.accountId) ?? 0) + 1);
  }
  const parts = [
    `${count(plan.toCreate.length, "activity", "activities")} to import`,
    `${plan.alreadyPresent.toLocaleString("en-CA")} already imported`,
    ...(plan.toReplace.length ? [`${plan.toReplace.length} to replace`] : []),
    ...(plan.unfinished ? [`${plan.unfinished.toLocaleString("en-CA")} still to check, from an unfinished import`]
      : plan.finishes ? [`${count(plan.finishes, "unfinished import")} to finish`] : []),
  ];
  return (
    <Section
      title="What will change"
      note={`${count(rows, "report row")} read. ${parts.join(", ")}. Some rows combine into one activity, such as a dividend and its withholding tax.`}
    >
      <div className="flex flex-wrap gap-2">
        {[...types].sort(([a], [b]) => byType(a, b)).map(([type, n]) => (
          <Badge key={type} variant="outline">{typeName(type)} {n.toLocaleString("en-CA")}</Badge>
        ))}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Wealthfolio account</TableHead><TableHead>NDEX account</TableHead><TableHead>Currency</TableHead>
            <TableHead>Account</TableHead><TableHead style={NUMBER}>New activities</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {plan.accounts.map((a) => (
            <TableRow key={a.ndexId}>
              <TableCell className="font-medium">{a.name}</TableCell>
              <TableCell>{a.ndexId}</TableCell>
              <TableCell>{a.currency}</TableCell>
              <TableCell>{a.problem ?? (a.existing ? "Already exists" : "Will be created")}</TableCell>
              <TableCell style={NUMBER}>{(perAccount.get(a.ndexId) ?? 0).toLocaleString("en-CA")}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Section>
  );
}

const SEVERITY = { error: "destructive", warning: "warning", info: "secondary" } as const;
const SEVERITY_NAME = { error: "Problem", warning: "Check", info: "Note" } as const;

function Notices({ diagnostics }: { diagnostics: Diagnostic[] }) {
  if (!diagnostics.length) return null;
  const order = { error: 0, warning: 1, info: 2 };
  return (
    <Section title="To review">
      <ul className="max-h-96 divide-y overflow-auto rounded-lg border">
        {[...diagnostics].sort((a, b) => order[a.severity] - order[b.severity]).map((d, i) => (
          <li key={i} className="flex gap-3 p-3 text-sm">
            <span><Badge variant={SEVERITY[d.severity]}>{SEVERITY_NAME[d.severity]}</Badge></span>
            <div>
              <p>{d.message}{d.accountId ? ` (account ${d.accountId}${d.page ? `, page ${d.page}` : ""})` : d.page ? ` (page ${d.page})` : ""}</p>
              {d.raw && <p className="text-muted-foreground break-all">{d.raw}</p>}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Memos({ plan }: { plan: ImportPlan }) {
  const memos = plan.normalized!.memos;
  return (
    <Section title="Read but not imported" note="These rows move no cash or units once taken together. They are kept in the import record.">
      <details className="rounded-lg border p-4">
        <summary className="cursor-pointer text-sm font-medium">
          {count(memos.reduce((n, m) => n + m.sources.length, 0), "row")} in {count(memos.length, "group")}
        </summary>
        <ul className="mt-3 max-h-96 space-y-3 overflow-auto text-sm">
          {memos.map((m, i) => (
            <li key={i}>
              <p>{m.reason}</p>
              {m.sources.map((s) => (
                <p key={s.id} className="text-muted-foreground">
                  {s.tradeDate} · {s.accountId} · {s.code} {s.symbol} · page {s.page}, row {s.rowOnPage}
                </p>
              ))}
            </li>
          ))}
        </ul>
      </details>
    </Section>
  );
}

function Returns(props: { monthly: PerformanceReport; summary: RorSummary; activity?: ActivityReport }) {
  const compared = compareReturns(props.monthly, props.summary, props.activity);
  if (!compared.length) return null;
  return (
    <Section
      title="Returns reported by NDEX"
      note="NDEX's summary counts service fees as withdrawals, so it shows returns before fees. Its monthly report shows returns after fees. The last column adds the fees back to the monthly returns, as an estimate. None of these are calculated by Wealthfolio."
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Period</TableHead><TableHead style={NUMBER}>Summary</TableHead>
            <TableHead style={NUMBER}>Monthly, linked</TableHead><TableHead style={NUMBER}>Monthly before fees</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {compared.map((c) => (
            <TableRow key={c.label}>
              <TableCell>{c.label} ({c.firstMonth} to {c.lastMonth})</TableCell>
              <TableCell style={NUMBER}>{c.summaryPct}%</TableCell>
              <TableCell style={NUMBER}>{c.linkedMonthlyPct}%</TableCell>
              <TableCell style={NUMBER}>{c.linkedBeforeFeesPct === null ? (props.activity ? "Not available" : "Needs the activity report") : `${c.linkedBeforeFeesPct}%`}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Section>
  );
}
