import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, Button, Input, Textarea,
} from "@wealthfolio/ui";
import { useState } from "react";
import type { PerformanceResult } from "../persistence/performance-service";
import { benchmarks, readHoldings, settingsProblem, type Benchmark, type BenchmarkSettings } from "../performance/benchmark";
import { count } from "./format";
import { Details, Grid, Section } from "./layout";
import { useKept } from "./use-kept";

/** Changes what is stored, so that an older copy of the settings on a page cannot overwrite it. */
export type SettingsChange = (now: BenchmarkSettings) => BenchmarkSettings;
interface Draft { id: string; name: string; text: string; isNew: boolean }

const asText = (b: Benchmark) => b.weights.map((w) => `${w.ticker} ${w.pct}`).join("\n");

const put = (draft: Draft): SettingsChange => (now) => {
  const own: Benchmark = { id: draft.id, name: draft.name.trim(), weights: readHoldings(draft.text) };
  const known = now.portfolios.some((p) => p.id === own.id);
  return { ...now, portfolios: known ? now.portfolios.map((p) => (p.id === own.id ? own : p)) : [...now.portfolios, own] };
};

/** In words why the draft cannot be saved, otherwise null. */
function draftProblem(draft: Draft, settings: BenchmarkSettings): string | null {
  try {
    return settingsProblem(put(draft)(settings));
  } catch (e) {
    return (e as Error).message;
  }
}

export function Portfolios({ result: r, busy, onChange }: { result: PerformanceResult; busy: boolean; onChange: (change: SettingsChange) => void }) {
  // Kept, because you may look something up on another page before you save.
  const [draft, setDraft] = useKept<Draft | null>("portfolio-draft", null);
  const [deleting, setDeleting] = useState<Benchmark | null>(null);
  const own = new Set(r.settings.portfolios.map((p) => p.id));
  const newId = () => {
    let at = Date.now();
    while (own.has(`mine-${at}`)) at++;
    return `mine-${at}`;
  };
  const edit = (d: Draft) => <Editor draft={d} settings={r.settings} busy={busy} onDraft={setDraft} onSave={() => { onChange(put(d)); setDraft(null); }} />;
  return (
    <Section title="What is in each portfolio"
      text="Open one to see its securities. You can add portfolios of your own, such as what you held with a previous advisor, or start from a copy. Yours are kept in Wealthfolio only; Yahoo Finance gets the tickers, never the shares.">
      {benchmarks(r.settings).map((b) => (
        <Details key={b.id} title={`${b.name} (${count(b.weights.length, "holding", "holdings")})`}>
          <Grid head={["Security", "Ticker", "Share"]} rows={[...b.weights].sort((x, y) => Number(y.pct) - Number(x.pct))
            .map((w) => [r.securities[w.ticker] ?? w.ticker, w.ticker, `${w.pct}%`])} />
          {draft?.id === b.id ? edit(draft) : (
            <div className="flex gap-2">
              {own.has(b.id) && <>
                <Button size="sm" variant="outline" disabled={busy || draft !== null} aria-label={`Edit ${b.name}`}
                  onClick={() => setDraft({ id: b.id, name: b.name, text: asText(b), isNew: false })}>Edit</Button>
                <Button size="sm" variant="outline" disabled={busy || draft !== null} aria-label={`Delete ${b.name}`} onClick={() => setDeleting(b)}>Delete</Button>
              </>}
              <Button size="sm" variant="outline" disabled={busy || draft !== null} aria-label={`Copy ${b.name}`}
                onClick={() => setDraft({ id: newId(), name: `${b.name}, copy`, text: asText(b), isNew: true })}>Copy</Button>
            </div>
          )}
        </Details>
      ))}
      {draft?.isNew ? <div className="space-y-3 rounded-lg border p-4"><p className="font-medium">New portfolio</p>{edit(draft)}</div> : (
        <Button variant="outline" disabled={busy || draft !== null} onClick={() => setDraft({ id: newId(), name: "", text: "", isNew: true })}>Add a portfolio</Button>
      )}
      <AlertDialog open={deleting !== null} onOpenChange={(open) => { if (!open) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the comparison and its list of holdings. Your accounts are not touched. It cannot be undone, but you can enter the portfolio again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              const id = deleting?.id;
              setDeleting(null);
              if (id) onChange((now) => ({ ...now, portfolios: now.portfolios.filter((p) => p.id !== id) }));
            }}>Delete portfolio</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  );
}

function Editor({ draft, settings, busy, onDraft, onSave }: {
  draft: Draft; settings: BenchmarkSettings; busy: boolean; onDraft: (d: Draft | null) => void; onSave: () => void;
}) {
  const problem = draftProblem(draft, settings);
  // An empty form is not a mistake yet.
  const started = draft.name.trim() !== "" || draft.text.trim() !== "";
  return (
    <div className="space-y-3">
      <label className="block space-y-1 text-sm">
        <span>Name</span>
        <Input value={draft.name} aria-label="Portfolio name" onChange={(e) => onDraft({ ...draft, name: e.target.value })} />
      </label>
      <label className="block space-y-1 text-sm">
        <span>Holdings: a ticker and its percentage on each line. Write tickers as Yahoo Finance does, with .TO for Toronto and .NE for Cboe Canada.</span>
        <Textarea rows={12} value={draft.text} aria-label="Portfolio holdings" placeholder={"XEQT.TO 60\nXBB.TO 40"}
          onChange={(e) => onDraft({ ...draft, text: e.target.value })} />
      </label>
      {started && problem && <p role="alert" className="text-destructive text-sm">{problem}.</p>}
      <div className="flex gap-2">
        <Button disabled={busy || problem !== null} onClick={onSave}>Save portfolio</Button>
        <Button variant="ghost" onClick={() => onDraft(null)}>Cancel</Button>
      </div>
    </div>
  );
}
