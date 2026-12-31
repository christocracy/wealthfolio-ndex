import { Alert, AlertDescription, AlertTitle, Button, Page, PageContent, PageHeader } from "@wealthfolio/ui";
import { calculatePerformance, type PerformanceResult } from "../persistence/performance-service";
import type { ValuationHost } from "../persistence/valuation-service";
import { PerformanceView } from "./performance-view";
import { keep, useKept } from "./use-kept";

interface Shown { result: PerformanceResult; at: string }
/** Fills in this page, open or not. Null when what is imported changes. */
export function showPerformance(result: PerformanceResult | null): void {
  keep("performance", result && { result, at: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) } satisfies Shown);
}

export function PerformancePage({ host }: { host: ValuationHost }) {
  const [result] = useKept<Shown | null>("performance", null);
  // The importer uses the same one, so that only one of them works at a time.
  const [step, setStep] = useKept<string | null>("step", null);
  const [problem, setProblem] = useKept<string | null>("performance-problem", null);

  const calculate = async () => {
    setProblem(null);
    setStep("Starting");
    try {
      showPerformance(await calculatePerformance(host, setStep));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setStep(null);
    }
  };

  return (
    <Page>
      <PageHeader heading="NDEX Returns & Fees" text="NDEX's printed returns beside the calculated ones, and the fees you paid" />
      <PageContent>
        <div className="space-y-8 pb-12">
          <div className="flex items-center gap-3">
            <Button disabled={step !== null} onClick={calculate}>{result ? "Calculate again" : "Calculate"}</Button>
            <p role="status" aria-live="polite" className="text-muted-foreground text-sm">
              {step ? `${step}…` : result ? `Calculated at ${result.at}.` : "Reads your imported transactions and changes none of them."}
            </p>
          </div>
          {problem && (
            <Alert variant="destructive">
              <AlertTitle>The check could not be made</AlertTitle>
              <AlertDescription>{problem}</AlertDescription>
            </Alert>
          )}
          {result && <PerformanceView result={result.result} />}
        </div>
      </PageContent>
    </Page>
  );
}
