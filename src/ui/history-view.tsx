import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, Badge, Button,
} from "@wealthfolio/ui";
import { useState } from "react";
import type { BatchStatus, BatchSummary } from "../persistence/batches";
import { count } from "./format";

const STATUS: Record<BatchStatus, { label: string; variant: "success" | "destructive" | "secondary" }> = {
  complete: { label: "Verified", variant: "success" },
  failed: { label: "Has problems", variant: "destructive" },
  running: { label: "Interrupted", variant: "destructive" },
  undoing: { label: "Partly undone", variant: "destructive" },
  undone: { label: "Undone", variant: "secondary" },
};

export function HistoryView({ batches, disabled, onUndo }: { batches: BatchSummary[]; disabled: boolean; onUndo: (id: string) => void }) {
  const [confirming, setConfirming] = useState<BatchSummary | null>(null);
  if (!batches.length) return null;
  const latest = [...batches].reverse().find((b) => b.status !== "undone");
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Past imports</h2>
      <ul className="divide-y rounded-lg border">
        {[...batches].reverse().map((b) => (
          <li key={b.id} className="flex items-center justify-between gap-4 p-4 text-sm">
            <div>
              <p className="font-medium">
                {b.periodStart ? `${b.periodStart} to ${b.periodEnd}` : `Reports for ${b.periodEnd}`}{" "}
                <Badge variant={STATUS[b.status].variant}>{STATUS[b.status].label}</Badge>
              </p>
              <p className="text-muted-foreground">
                {new Date(b.createdAt).toLocaleString()} · {b.status === "running" ? "This import was cut off." : b.status === "undoing" ? "Undoing this import was cut off."
                  : `${b.imported.toLocaleString("en-CA")} imported, ${b.alreadyPresent.toLocaleString("en-CA")} already there${b.replaced ? `, ${b.replaced} replaced` : ""}`}
              </p>
              {b.problems.map((p) => <p key={p}>{p}</p>)}
              {b.status === "undoing" && <p>{b.id === latest?.id ? "Undo it again, or drop" : "Drop"} the same reports in again to get it back.</p>}
              {(b.status === "running" || b.status === "failed") && <p>Drop the same reports in again to finish it{b.id === latest?.id ? ", or undo it" : ""}.</p>}
            </div>
            {b.id === latest?.id && (
              <Button variant="outline" size="sm" disabled={disabled} onClick={() => setConfirming(b)}>Undo</Button>
            )}
          </li>
        ))}
      </ul>
      <AlertDialog open={confirming !== null} onOpenChange={(open) => { if (!open) setConfirming(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Undo this import?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes {confirming?.imported ? count(confirming.imported, "activity", "activities") : "whatever this import saved"} from Wealthfolio, including anything you edited
              since. Accounts it created stay. You can import the same reports again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (confirming) onUndo(confirming.id); setConfirming(null); }}>Undo import</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
