import { Badge, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@wealthfolio/ui";
import type { CheckGroup, Reconciliation } from "../reconciliation/reconcile";
import { figure, NUMBER } from "./format";

function status(group: CheckGroup) {
  const failed = group.checks.filter((c) => !c.ok).length;
  const rounded = group.checks.filter((c) => c.ok && !c.exact).length;
  if (failed) return <Badge variant={group.isAdvisory ? "warning" : "destructive"}>{failed} of {group.checks.length} {failed === 1 ? "does" : "do"} not match</Badge>;
  if (rounded)
    return <Badge variant="secondary">{group.checks.length - rounded} exact, {rounded} within rounding</Badge>;
  return <Badge variant="success">{group.checks.length} of {group.checks.length} exact</Badge>;
}

export function ReconciliationView({ result }: { result: Reconciliation }) {
  return (
    <div className="divide-y rounded-lg border">
      {result.groups.map((group) => (
        <details key={group.id} open={group.checks.some((c) => !c.ok)} className="p-4">
          <summary className="cursor-pointer">
            <span className="font-medium" style={{ marginRight: 12 }}>{group.title}</span>
            {status(group)}
          </summary>
          <p className="text-muted-foreground my-2 text-sm">{group.note}</p>
          <div className="max-h-96 overflow-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Item</TableHead>
                  <TableHead style={NUMBER}>NDEX</TableHead>
                  <TableHead style={NUMBER}>Rebuilt</TableHead>
                  <TableHead style={NUMBER}>Difference</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...group.checks].sort((a, b) => Number(a.ok) - Number(b.ok) || Number(a.exact) - Number(b.exact)).map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>{c.label}</TableCell>
                    <TableCell style={NUMBER}>{figure(c.expected)}</TableCell>
                    <TableCell style={NUMBER}>{figure(c.actual)}</TableCell>
                    <TableCell style={NUMBER} className={c.ok ? "text-muted-foreground" : "text-destructive font-medium"}>
                      {figure(c.difference)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </details>
      ))}
      {result.skipped.map((reason) => (
        <p key={reason} className="text-muted-foreground p-4 text-sm">Not checked. {reason}.</p>
      ))}
    </div>
  );
}
