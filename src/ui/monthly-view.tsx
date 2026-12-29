import { Alert, AlertDescription, AlertTitle, Badge, Button } from "@wealthfolio/ui";
import type { StepStatus, UpdateRecord, UpdateResult } from "../persistence/monthly-service";
import type { MonthlyStatus, ReportNeeded } from "../workflow/schedule";
import { dollars, pct, signed } from "./format";
import { Details, Grid, Section } from "./layout";

/** As NDEX names them in its report list. */
const REPORTS: Record<ReportNeeded["report"], string> = {
  activity: "Client Activity Report", position: "Position report", performance: "Monthly Rate of Return Report",
};
const STATUS: Record<StepStatus, { label: string; variant: "success" | "warning" | "destructive" | "secondary" }> = {
  done: { label: "Done", variant: "success" }, attention: { label: "Take a look", variant: "warning" },
  skipped: { label: "Skipped", variant: "secondary" }, failed: { label: "Failed", variant: "destructive" },
};
const monthLabel = (month: string) => new Date(`${month}-15T12:00:00`).toLocaleDateString("en-CA", { month: "long", year: "numeric" });

export function DueView({ status }: { status: MonthlyStatus }) {
  const month = monthLabel(status.month);
  return (
    <Section
      title={status.due ? `${month} is ready to import` : "You are up to date"}
      text={status.due
        ? "Export these from NDEX, in one PDF or several, then drop them in the box above together."
        : `The next reports are for ${month}. Export them from ${status.availableFrom}.`}
    >
      <ul className="divide-y rounded-lg border">
        {status.reports.map((r) => (
          <li key={r.report} className="flex items-center justify-between gap-4 p-4 text-sm">
            <div>
              <p className="font-medium">{REPORTS[r.report]}</p>
              <p className="text-muted-foreground">{r.report === "activity" ? `${r.from ?? "The day your accounts were opened"} to ${r.to} or later` : r.report === "position" ? "As of the last day of the activity report" : `${r.from ? monthLabel(r.from.slice(0, 7)) : "The month your accounts were opened"} to ${month}`}</p>
              {r.report === "activity" && <p className="text-muted-foreground">Start on the same day every time. A later start is refused, because NDEX can still change old trades.</p>}
            </div>
            {status.due && <Badge variant={r.have ? "success" : "secondary"}>{r.have ? "Imported" : "Needed"}</Badge>}
          </li>
        ))}
      </ul>
      {status.due && (
        <p className="text-muted-foreground text-sm">
          Best added every month, although an import works without them: the Realized and Unrealized Gain and Loss Reports. They fill in book
          costs that the activity report does not show, and correct them when NDEX does. Start the realized gains on the same day as the
          activity report. The unrealized gains have no dates to choose, so leave the end of the activity, position and realized gains reports
          on “Current Date”. Then all four end on the same day. Drop them in together, even if the activity report is already imported.
        </p>
      )}
    </Section>
  );
}

export function UpdateView({ result, disabled, onSave }: { result: UpdateResult; disabled: boolean; onSave: () => void }) {
  const { change: c, record } = result;
  return (
    <Section title="This update" text={record ? `Your portfolio through ${record.through}, in Canadian dollars.` : undefined}>
      {c && (
        <div className="space-y-2">
          <Grid
            head={[`Since ${c.since}`, "Amount"]}
            rows={[
              ["Value then", dollars(c.before)], ["Money added or taken out", signed(dollars(c.added))],
              ["Gain or loss", signed(dollars(c.gain))], [`Value on ${record?.through}`, dollars(c.now)],
            ]}
          />
          {c.recorded && (
            <Alert variant="warning">
              <AlertTitle>An earlier value changed</AlertTitle>
              <AlertDescription>
                The last update recorded {dollars(c.recorded)} for {c.since}. It is now {dollars(c.before)}, because prices, rates or transactions
                from before that day changed.
              </AlertDescription>
            </Alert>
          )}
        </div>
      )}
      <ul className="divide-y rounded-lg border">
        {result.steps.map((s) => (
          <li key={s.id} className="p-4 text-sm">
            <p className="flex items-center justify-between gap-4 font-medium">{s.name} <Badge variant={STATUS[s.status].variant}>{STATUS[s.status].label}</Badge></p>
            {s.details.map((d) => <p key={d} className="text-muted-foreground">{d}</p>)}
          </li>
        ))}
      </ul>
      {result.performance && (
        <div className="space-y-2">
          <Button variant="outline" disabled={disabled} onClick={onSave}>Save analytics file</Button>
          <p className="text-muted-foreground text-sm">
            For an AI assistant to read, if you set one up. It holds totals, returns and your retirement plan, but no account names, account
            numbers, holdings or transactions.
          </p>
        </div>
      )}
    </Section>
  );
}

export function PastUpdates({ updates }: { updates: UpdateRecord[] }) {
  if (!updates.length) return null;
  const money = (v: string | null) => (v === null ? "–" : dollars(v));
  return (
    <Details title="Past updates">
      <div className="overflow-x-auto">
        <Grid
          head={["Through", "Investments", "Return per year", "Net worth", "Yearly spending the plan supports"]}
          rows={[...updates].reverse().map((u) => [u.through, dollars(u.value), pct(u.twrAnnual), money(u.netWorth), money(u.affordable)])}
        />
      </div>
      <p className="text-muted-foreground text-sm">Figures as they were calculated at the time. Later price corrections do not change them.</p>
    </Details>
  );
}
