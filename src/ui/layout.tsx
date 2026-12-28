import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@wealthfolio/ui";
import type { ReactNode } from "react";
import { NUMBER } from "./format";

export function Section({ title, text, children }: { title: string; text?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        {text && <p className="text-muted-foreground text-sm">{text}</p>}
      </div>
      {children}
    </section>
  );
}

export function Grid({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <Table>
      <TableHeader><TableRow>{head.map((h, i) => <TableHead key={h} style={i ? NUMBER : undefined}>{h}</TableHead>)}</TableRow></TableHeader>
      <TableBody>
        {rows.map((r, n) => (
          <TableRow key={n}>
            {r.map((c, i) => {
              // A lone second cell is a message that takes the whole row.
              const message = r.length === 2 && head.length > 2 && i === 1;
              return <TableCell key={i} colSpan={message ? head.length - 1 : 1} style={i && !message ? NUMBER : { whiteSpace: "nowrap" }}>{c}</TableCell>;
            })}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export const Details = ({ title, children, open }: { title: string; children: ReactNode; open?: boolean }) => (
  <details className="rounded-lg border p-4" open={open}>
    <summary className="cursor-pointer font-medium">{title}</summary>
    <div className="mt-3 space-y-2">{children}</div>
  </details>
);
