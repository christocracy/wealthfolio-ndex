import { Alert, AlertDescription, AlertTitle, Page, PageContent, PageHeader } from "@wealthfolio/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { calculateRetirement, householdProblems, readHousehold, savePlan, type Household, type RetirementHost, type RetirementResult } from "../persistence/retirement-service";
import type { Plan } from "../retirement/plan";
import { PlanForm } from "./plan-form";
import { RetirementView } from "./retirement-view";
import { keep, outdateUpdate, useKept } from "./use-kept";

export function RetirementPage({ host, visit }: { host: RetirementHost; /** Changes each time you open the page. */ visit?: unknown }) {
  const [household, setHousehold] = useState<Household | null>(null);
  const [result, setResult] = useState<RetirementResult | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [step] = useKept<string | null>("step", null);

  // One at a time, so that coming back to the page cannot overtake a save and show the older plan.
  const queue = useRef(Promise.resolve());
  const refresh = useCallback((plan?: Plan) => {
    setBusy(true);
    queue.current = queue.current.then(async () => {
      setBusy(true);
      setProblem(null);
      try {
        if (plan) {
          await savePlan(host, plan);
          outdateUpdate();
        }
        const read = await readHousehold(host);
        const problems = householdProblems(read);
        setHousehold(read);
        if (plan) keep("plan-draft", null);
        setMissing(problems);
        // Lets the page draw before a second of arithmetic.
        await new Promise((done) => setTimeout(done, 30));
        setResult(problems.length ? null : calculateRetirement(read));
      } catch (e) {
        setResult(null);
        setProblem(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    });
  }, [host]);
  // On every visit, for new values. An import or update that is still going on would give half of them.
  useEffect(() => { if (!step) refresh(); }, [refresh, step, visit]);

  return (
    <Page>
      <PageHeader heading="Retirement" text="What you own, who owns it, and how long it could last" />
      <PageContent>
        <div className="space-y-8 pb-12">
          <p role="status" aria-live="polite" className="text-muted-foreground text-sm">
            {step ? `${step}…` : busy ? "Calculating…" : household?.valuedOn ? `Accounts at Wealthfolio's values of ${household.valuedOn}.` : ""}
          </p>
          {problem && (
            <Alert variant="destructive"><AlertTitle>The projection could not be calculated</AlertTitle><AlertDescription>{problem}</AlertDescription></Alert>
          )}
          {household?.warnings.map((w) => <Alert key={w}><AlertDescription>{w}.</AlertDescription></Alert>)}
          {!busy && missing.length > 0 && (
            <Alert>
              <AlertTitle>Still needed</AlertTitle>
              <AlertDescription><ul className="list-disc" style={{ paddingLeft: 20 }}>{missing.map((m) => <li key={m}>{m}</li>)}</ul></AlertDescription>
            </Alert>
          )}
          {household && result && <RetirementView household={household} result={result} />}
          {household && <PlanForm household={household} open={!result} busy={busy || step !== null} onSave={refresh} />}
        </div>
      </PageContent>
    </Page>
  );
}
