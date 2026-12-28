import { Alert, AlertDescription, AlertTitle, Button, Page, PageContent, PageHeader } from "@wealthfolio/ui";
import { useCallback, useEffect, useRef } from "react";
import { parseDocument } from "../ingestion/parse-document";
import type { ParsedDocument } from "../ingestion/types";
import { listBatches, type BatchSummary } from "../persistence/batches";
import { buildSnapshot, SNAPSHOT_NAME } from "../analytics/snapshot";
import type { ImportHost } from "../persistence/host";
import { listUpdates, readStatus, runUpdate, type MonthlyHost, type UpdateRecord, type UpdateResult } from "../persistence/monthly-service";
import { checkValuation, type ValuationResult } from "../persistence/valuation-service";
import type { MonthlyStatus } from "../workflow/schedule";
import { commitImport, planImport, undoImport, type ImportPlan } from "../persistence/import-service";
import { DropZone } from "./drop-zone";
import { count } from "./format";
import { HistoryView } from "./history-view";
import { DueView, PastUpdates, UpdateView } from "./monthly-view";
import { showPerformance } from "./performance-page";
import { PlanView } from "./plan-view";
import { useKept } from "./use-kept";
import { ValuationView } from "./valuation-view";

type Notice = { variant: "success" | "destructive"; title: string; lines: string[] };
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function ImporterPage({ host, visit }: { host: ImportHost & MonthlyHost; /** Changes each time you open the page. */ visit?: unknown }) {
  const [plan, setPlan] = useKept<ImportPlan | null>("plan", null);
  const [batches, setBatches] = useKept<BatchSummary[]>("batches", []);
  const [status, setStatus] = useKept<MonthlyStatus | null>("status", null);
  const [updates, setUpdates] = useKept<UpdateRecord[]>("updates", []);
  const [update, setUpdate] = useKept<UpdateResult | null>("update", null);
  const [valuation, setValuation] = useKept<ValuationResult | null>("valuation", null);
  const [step, setStep] = useKept<string | null>("step", null);
  const [notice, setNotice] = useKept<Notice | null>("notice", null);
  const [unreadable, setUnreadable] = useKept<string | null>("unreadable", null);
  const [changed, setChanged] = useKept("changed", false);
  const busy = step !== null;

  // The button is at the bottom of a long preview and the result shows at the top.
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { if (notice || busy) top.current?.scrollIntoView({ block: "end" }); }, [notice, busy]);

  const refresh = useCallback(async () => {
    setBatches(await listBatches(host));
    setUpdates(await listUpdates(host));
    setStatus(await readStatus(host));
  }, [host]);
  const showLists = () => refresh().then(() => setUnreadable(null), (e) => setUnreadable(messageOf(e)));

  /** One operation at a time: the page is busy from the click until the lists show the true state, whatever happens. */
  const run = async (first: string, failure: string, work: () => Promise<void>, keepNotice = false) => {
    setStep(first);
    if (!keepNotice) setNotice(null);
    try {
      await work();
    } catch (e) {
      setNotice({ variant: "destructive", title: failure, lines: [messageOf(e)] });
    } finally {
      await showLists();
      setStep(null);
    }
  };

  // On every visit, because the reports that are due depend on the date.
  useEffect(() => { if (!busy) void showLists(); }, [visit, busy]);

  const compare = () => run("Reading saved reports", "The month-ends could not be compared", async () => {
    setValuation(null);
    setValuation(await checkValuation(host, setStep));
  });

  const updateAll = (afterImport = false) => run("Refreshing market prices", afterImport ? "Your reports were imported, but the update did not finish" : "The update did not finish", async () => {
    setUpdate(null);
    setChanged(false);
    const result = await runUpdate(host, setStep);
    setUpdate(result);
    setValuation(result.valuation);
    if (result.performance) showPerformance(result.performance);
  }, afterImport);

  const saveFile = (result: UpdateResult) => run("Saving the analytics file", "The analytics file was not saved", async () => {
    const saved = await host.files.openSaveDialog(JSON.stringify(buildSnapshot(result), null, 1), SNAPSHOT_NAME)
      .catch((e) => { throw new Error(`${messageOf(e)} Check that you can write to that folder, then save again.`); });
    if (saved !== false) setNotice({ variant: "success", title: "Analytics file saved", lines: [] });
  });

  const open = (files: File[]) => run("Reading your reports", "These reports could not be read", async () => {
    setPlan(null);
    setValuation(null);
    setUpdate(null);
    const documents: ParsedDocument[] = [];
    for (const file of files) {
      setStep(`Reading ${file.name}`);
      const document = await parseDocument(file.name, new Uint8Array(await file.arrayBuffer()))
        .catch((e) => { throw new Error(`${file.name}: ${messageOf(e)}`); });
      // The same file dropped twice is one report.
      if (!documents.some((d) => d.sha256 === document.sha256)) documents.push(document);
    }
    setStep("Reconciling");
    setPlan(await planImport(host, documents));
  });

  const save = async (current: ImportPlan) => {
    let imported = false;
    await run("Checking for changes", "The import did not finish", async () => {
      // Plan again: Wealthfolio may have changed since the preview was drawn.
      const fresh = await planImport(host, current.documents);
      if (fresh.blockers.length || fresh.toCreate.length !== current.toCreate.length || fresh.toReplace.length !== current.toReplace.length) {
        setPlan(fresh);
        throw new Error("Wealthfolio changed since this preview. Check the updated preview, then import again");
      }
      showPerformance(null);
      const { batch, verified } = await commitImport(host, fresh, setStep);
      setPlan(null);
      imported = verified;
      setNotice(verified
        ? {
            variant: "success", title: "Import complete",
            lines: [fresh.activity
              ? `${count(batch.imported, "activity", "activities")} imported${fresh.unfinished ? `, and ${fresh.unfinished.toLocaleString("en-CA")} from an unfinished import are now checked` : ""}. Cash in every account matches NDEX, read back from Wealthfolio.`
              : "The reported figures were saved."],
          }
        : { variant: "destructive", title: "Imported, but it does not match NDEX", lines: [...batch.problems, "Undo this import below."] });
    });
    if (imported) await updateAll(true);
  };

  const undo = (id: string) => run("Finding this import's activities", "The import was not fully undone", async () => {
    setPlan(null);
    setValuation(null);
    setUpdate(null);
    showPerformance(null);
    const batch = await undoImport(host, id, setStep);
    setNotice({ variant: "success", title: "Import undone", lines: batch.problems });
  });

  const newSnapshots = plan !== null && plan.snapshots.length > 0;
  const nothingToDo = plan !== null && !plan.toCreate.length && !plan.toReplace.length && !newSnapshots && !plan.unfinished && !plan.finishes && !plan.coversMore;
  const lastImport = batches.filter((b) => b.status === "complete").at(-1);
  // Before anything else, a cut-off or failed import has to be finished or undone.
  const settled = batches.every((b) => b.status === "complete" || b.status === "undone");
  const outdated = lastImport !== undefined && !updates.some((u) => u.batchId === lastImport.id);
  return (
    <Page>
      <PageHeader heading="NDEX Importer" text="Import NDEX Systems reports and check them to the cent" />
      <PageContent>
        <div className="space-y-8 pb-12">
          <div ref={top} />
          {notice && (
            <Alert variant={notice.variant}>
              <AlertTitle>{notice.title}</AlertTitle>
              {notice.lines.length > 0 && <AlertDescription>{notice.lines.map((l) => <p key={l}>{l}</p>)}</AlertDescription>}
            </Alert>
          )}
          {!plan && <DropZone disabled={busy} onFiles={open} />}
          <p role="status" aria-live="polite" className="text-muted-foreground text-sm">{step ? `${step}…` : ""}</p>
          {plan && (
            <>
              <PlanView plan={plan} />
              <div className="flex items-center gap-3">
                <Button disabled={busy || plan.blockers.length > 0 || nothingToDo} onClick={() => save(plan)}>
                  {plan.toCreate.length ? `Import ${count(plan.toCreate.length, "activity", "activities")}` : plan.toReplace.length ? "Import the corrections"
                    : plan.unfinished || plan.finishes ? "Finish the import" : newSnapshots ? "Save reported figures" : plan.coversMore ? "Count these days as imported" : plan.blockers.length ? "Import" : "Nothing new to import"}
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => setPlan(null)}>Cancel</Button>
              </div>
            </>
          )}
          {!plan && update && <UpdateView result={update} disabled={busy} onSave={() => saveFile(update)} />}
          {!plan && !busy && status && settled && <DueView status={status} />}
          {!plan && lastImport && (
            <div className="space-y-3">
              {!busy && (!settled || outdated || changed) && (
                <p className="text-sm">
                  {!settled ? "Prices and results can be updated once the unfinished import below is finished or undone."
                    : outdated ? "Prices and results have not been updated since your last import." : "Your plan or the benchmarks changed since the last update."}
                </p>
              )}
              <Button variant={settled && (outdated || changed) ? "default" : "outline"} disabled={busy || !settled} onClick={() => updateAll()}>{update ? "Update again" : "Update prices and results"}</Button>
              <PastUpdates updates={updates} />
            </div>
          )}
          {!plan && lastImport && (
            <section className="space-y-3">
              <div>
                <h2 className="text-lg font-semibold">Month-end values</h2>
                <p className="text-muted-foreground text-sm">
                  Rebuilds what the household was worth from your transactions, market prices and exchange rates, and compares it with NDEX.
                </p>
              </div>
              <Button variant="outline" disabled={busy} onClick={compare}>Compare with NDEX</Button>
              {valuation && <ValuationView result={valuation} />}
            </section>
          )}
          {unreadable && <Alert variant="destructive"><AlertTitle>Past imports could not be read</AlertTitle><AlertDescription>{unreadable}</AlertDescription></Alert>}
          <HistoryView batches={batches} disabled={busy} onUndo={undo} />
        </div>
      </PageContent>
    </Page>
  );
}
