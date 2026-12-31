import { Button, Input } from "@wealthfolio/ui";
import { useRef, useState, type ReactNode } from "react";
import type { Household } from "../persistence/retirement-service";
import { FIGURES } from "../retirement/pensions";
import { cleanNumber, CORPORATIONS, isNumber, OWNERS, readPlan, type CorporateBalance, type Owner, type Plan, type Pool } from "../retirement/plan";
import { ownerProblem } from "../retirement/wealth";
import { dollars, figure, NUMBER } from "./format";
import { Details, Grid } from "./layout";
import { useKept } from "./use-kept";

const POOL_NAMES: Record<Pool, string> = { nonRegistered: "Non-registered", corporate: "Companies", rrsp: "RRSP and FHSA", tfsa: "TFSA" };
type TextKey = { [K in keyof Plan]: Plan[K] extends string ? K : never }[keyof Plan];

const SELECT = "border-input bg-background h-9 w-full rounded-md border px-2 text-sm";
export function Choice<T extends string>({ value, options, onChange, label }: { value: T | ""; options: [T | "", string][]; onChange: (v: T) => void; label: string }) {
  return (
    <select className={SELECT} aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
    </select>
  );
}

/** Shows 1,234.50 but edits 1234.50. */
function NumberInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const [editing, setEditing] = useState(false);
  return (
    <Input inputMode="decimal" aria-label={label} style={NUMBER} value={!editing && isNumber(value) ? figure(value) : value}
      onFocus={() => setEditing(true)} onChange={(e) => onChange(e.target.value)}
      onBlur={(e) => { setEditing(false); onChange(cleanNumber(e.target.value)); }} />
  );
}

/** Shows what you type as you type it, and the amounts it was read as when you leave the field. */
function Milestones({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <Input value={text ?? value.join(" ")} onBlur={() => setText(null)}
      onChange={(e) => { setText(e.target.value); onChange(e.target.value.trim().split(/[\s;]+/).filter(Boolean).map(cleanNumber)); }} />
  );
}

export function PlanForm({ household, open, busy, onSave }: { household: Household; open: boolean; busy: boolean; onSave: (plan: Plan) => void }) {
  // Kept, because you may look things up on another page before you save.
  const [kept, setDraft] = useKept<Plan | null>("plan-draft", null);
  const draft = kept ?? household.plan;
  const [message, setMessage] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const set = (change: Partial<Plan>) => {
    setMessage(null);
    setDraft({ ...draft, ...change });
  };
  const save = () => {
    setMessage(null);
    onSave(draft);
  };
  const changed = JSON.stringify(draft) !== JSON.stringify(household.plan);

  const field = (key: TextKey, label: string, hint?: ReactNode, kind: "number" | "month" = "number") => (
    <label key={key} className="space-y-1 text-sm">
      <span>{label}</span>
      {kind === "month"
        ? <Input value={draft[key]} placeholder="YYYY-MM" aria-label={label} onChange={(e) => set({ [key]: e.target.value.trim() })} />
        : <NumberInput label={label} value={draft[key]} onChange={(v) => set({ [key]: v })} />}
      {hint && <span className="text-muted-foreground block text-xs">{hint}</span>}
    </label>
  );
  const choice = <T extends string>(key: TextKey, label: string, options: [T, string][]) => (
    <label key={key} className="space-y-1 text-sm">
      <span>{label}</span>
      <Choice<T> label={label} value={draft[key] as T} options={options} onChange={(v) => set({ [key]: v })} />
    </label>
  );
  const group = (title: string, children: ReactNode, text?: ReactNode) => (
    <fieldset className="space-y-3 border-t pt-4">
      <legend className="sr-only">{title}</legend>
      <div><p className="font-medium">{title}</p>{text && <p className="text-muted-foreground text-sm">{text}</p>}</div>
      <div className="grid gap-4 md:grid-cols-3">{children}</div>
    </fieldset>
  );
  const pools = (Object.keys(POOL_NAMES) as Pool[]).map((p): [Pool, string] => [p, POOL_NAMES[p]]);
  const kinds: ["fixed" | "variable", string][] = [["fixed", "Fixed"], ["variable", "Variable"]];

  const load = async (chosen: File | undefined) => {
    if (!chosen) return;
    try {
      const plan = readPlan(await chosen.text());
      // A file cannot know Wealthfolio's account ids, so owners chosen here are kept.
      setDraft({ ...plan, owners: { ...draft.owners, ...plan.owners } });
      setMessage("The file is loaded below. Check it, then save.");
    } catch (e) {
      setMessage(`The file could not be read: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const setBalance = (i: number, change: Partial<CorporateBalance>) =>
    set({ balances: draft.balances.map((b, n) => (n === i ? { ...b, ...change } : b)) });
  const setLump = (i: number, change: Partial<Plan["lumpSums"][number]>) =>
    set({ lumpSums: draft.lumpSums.map((l, n) => (n === i ? { ...l, ...change } : l)) });

  return (
    <Details title="Accounts, balances and assumptions" open={open}>
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={busy || !changed} onClick={save}>Save and calculate</Button>
        <Button variant="outline" disabled={busy} onClick={() => file.current?.click()}>Load from a file</Button>
        <input ref={file} type="file" accept="application/json,.json" className="hidden" aria-label="Retirement plan file"
          onChange={(e) => { void load(e.target.files?.[0]); e.target.value = ""; }} />
        <p role="status" className="text-muted-foreground text-sm">{message ?? (changed ? "You have unsaved changes." : "")}</p>
      </div>

      <div className="space-y-3 pt-2">
        <p className="font-medium">Who owns each account</p>
        <Grid head={["Account", "Type", "Worth", "Owner"]} rows={household.accounts.map((a) => {
          const owner = draft.owners[a.id] ?? null;
          const problem = owner && ownerProblem({ ...a, owner });
          return [a.name, a.registration, a.value === null ? "No complete value" : dollars(a.value),
            <span key="o" className="block space-y-1" style={{ minWidth: 150 }}>
              <Choice<Owner> label={`Owner of ${a.name}`} value={owner ?? ""} options={[["", "Choose…"], ...OWNERS.map((o): [Owner, string] => [o, o])]}
                onChange={(o) => { const owners = { ...draft.owners }; if (o) owners[a.id] = o; else delete owners[a.id]; set({ owners }); }} />
              {problem && <span className="text-destructive block text-xs">{problem}</span>}
            </span>];
        })} />
      </div>

      <div className="space-y-3 border-t pt-4">
        <div>
          <p className="font-medium">Corporate tax balances</p>
          <p className="text-muted-foreground text-sm">Copy these from your accountant. They are kept as a dated record and are not used in any calculation.</p>
        </div>
        {draft.balances.map((b, i) => (
          <div key={i} className="grid gap-4 md:grid-cols-3">
            <label className="space-y-1 text-sm"><span>Company</span>
              <Choice label="Company" value={b.owner} options={CORPORATIONS.map((c): [typeof c, string] => [c, c])} onChange={(owner) => setBalance(i, { owner })} /></label>
            <label className="space-y-1 text-sm"><span>As of</span>
              <Input value={b.asOf} placeholder="YYYY-MM-DD" onChange={(e) => setBalance(i, { asOf: e.target.value.trim() })} /></label>
            {([["cda", "CDA"], ["grip", "GRIP"], ["eligibleRdtoh", "Eligible RDTOH"], ["nonEligibleRdtoh", "Non-eligible RDTOH"]] as const).map(([k, name]) => (
              <label key={k} className="space-y-1 text-sm"><span>{name}</span><NumberInput label={name} value={b[k]} onChange={(v) => setBalance(i, { [k]: v })} /></label>
            ))}
            <Button variant="ghost" onClick={() => set({ balances: draft.balances.filter((_, n) => n !== i) })}>Remove</Button>
          </div>
        ))}
        <Button variant="outline" size="sm" onClick={() => set({ balances: [...draft.balances, { owner: "HoldCo", asOf: "", cda: "", grip: "", eligibleRdtoh: "", nonEligibleRdtoh: "" }] })}>Add balances</Button>
      </div>

      {group("You", <>
        {field("birthMonth", "Birth month", undefined, "month")}
        {field("retirementAge", "Retire at age")}
        {field("planToAge", "Plan until age", "About 1 in 4 couples aged 50 has someone alive at 98")}
      </>)}

      {group("Spending in retirement", <>
        {choice("spendingMode", "How to set it", [["rate", "A share of the portfolio"], ["amount", "An amount"]])}
        {draft.spendingMode === "rate"
          ? field("withdrawalRate", "Yearly withdrawal, % of the portfolio at retirement", "Before tax. Rises with inflation")
          : <>
            {field("spendingBefore", draft.saleMonth ? "Per year, until the house is sold" : "Per year", "After tax, without mortgage payments")}
            {draft.saleMonth && field("spendingAfter", "Per year, after the sale", "Include rent if you will not buy")}
          </>}
        {choice("firstPool", "Withdraw first from", pools)}
      </>, "In today's dollars.")}

      {group("Saving and markets", <>
        {field("contribution", "Added per year until retirement", "From your business, in today's dollars")}
        {choice("contributionPool", "Added to", pools)}
        {field("returnPct", "Investment return before fees, %")}
        {field("feePct", "Investment fees, %", "See Fees on the NDEX Returns & Fees page")}
        {field("inflationPct", "Inflation, %")}
        {field("badYear1", "Stress test: first bad year, %")}
        {field("badYear2", "Stress test: second bad year, %")}
      </>, "The starting values follow the 2026 FP Canada guidelines for 60% stocks and 40% bonds.")}

      {group("Tax", <>
        {field("taxCorporate", "On money taken from companies, %")}
        {field("taxRrsp", "On RRSP and FHSA withdrawals, %")}
        {field("taxNonRegistered", "On non-registered withdrawals, %")}
        {field("taxPension", "On QPP and OAS, %")}
        {field("growthTaxCorporate", "On growth inside companies, %")}
        {field("growthTaxNonRegistered", "On non-registered growth, %")}
      </>, "Flat rates that you choose, not a tax calculation. Ask your accountant for rates that fit you.")}

      {group("House", <>
        {field("houseAsOf", "House and mortgage figures are from", undefined, "month")}
        {field("homeValue", "House value", <Offers household={household} kind="property" onUse={(v) => set({ homeValue: v })} />)}
        {field("homeGrowthPct", "House price growth, %")}
        {field("saleMonth", "Sell in", "Leave empty to keep the house", "month")}
        {draft.saleMonth && field("saleCostPct", "Selling costs, %")}
        {draft.saleMonth && field("replacementValue", "Next home, today's price", "0 if you will rent")}
      </>)}

      {group("Mortgage", <>
        {field("mortgageBalance", "Balance", <Offers household={household} kind="liability" onUse={(v) => set({ mortgageBalance: v })} />)}
        {field("mortgagePayment", "Monthly payment")}
        {field("mortgageRate", "Rate, %")}
        {choice("mortgageKind", "Type", kinds)}
        {field("renewalMonth", "Renews in", undefined, "month")}
        {field("renewalRate", "Rate after renewal, %")}
        {choice("renewalKind", "Type after renewal", kinds)}
        {(draft.mortgageKind === "variable" || draft.renewalKind === "variable") && field("variableStep", "Variable rate changes by, points a year")}
      </>)}
      <div className="space-y-2">
        <p className="text-sm">Lump-sum payments, taken from the portfolio</p>
        {draft.lumpSums.map((l, i) => (
          <div key={i} className="grid gap-4 md:grid-cols-3">
            <Input value={l.month} placeholder="YYYY-MM" aria-label="Month of the lump sum" onChange={(e) => setLump(i, { month: e.target.value.trim() })} />
            <NumberInput label="Amount of the lump sum" value={l.amount} onChange={(amount) => setLump(i, { amount })} />
            <Button variant="ghost" onClick={() => set({ lumpSums: draft.lumpSums.filter((_, n) => n !== i) })}>Remove</Button>
          </div>
        ))}
        <Button variant="outline" size="sm" onClick={() => set({ lumpSums: [...draft.lumpSums, { month: "", amount: "" }] })}>Add a lump sum</Button>
      </div>

      {group("QPP and OAS", <>
        {field("qpp65", "Your QPP at 65, per month", `From your Statement of Participation, in today's dollars. The ${FIGURES.qppYear} maximum is ${figure(FIGURES.qppMaximum)}`)}
        {field("qppAge", "Start QPP at age", "60 to 72")}
        {field("oasAge", "Start OAS at age", "65 to 70")}
        {field("oasYears", "Years in Canada after 18, by then", "40 gives the full pension")}
        {field("oasLostPct", "OAS repaid because of income, %", `Repayment starts at ${figure(FIGURES.oasThreshold)} of yearly income (${FIGURES.oasThresholdYear})`)}
        {field("oasMonthly", "Full OAS pension at 65, per month", `Published for ${FIGURES.oasPeriod}`)}
        {field("spouseBirthMonth", "Spouse's birth month", "Leave empty to plan for one person", "month")}
        {draft.spouseBirthMonth && <>
          {field("spouseQpp65", "Spouse's QPP at 65, per month")}
          {field("spouseQppAge", "Spouse starts QPP at age")}
          {field("spouseOasAge", "Spouse starts OAS at age")}
          {field("spouseOasYears", "Spouse's years in Canada after 18")}
          {field("spouseOasLostPct", "Spouse's OAS repaid because of income, %")}
        </>}
      </>, "Statements assume that you keep contributing. If you stop work early, your QPP will be lower.")}

      <label className="block space-y-1 border-t pt-4 text-sm">
        <span>Milestones, separated by spaces</span>
        <Milestones value={draft.targets} onChange={(targets) => set({ targets })} />
      </label>
      <Button disabled={busy || !changed} onClick={save}>Save and calculate</Button>
    </Details>
  );
}

/** Copies a value already in Wealthfolio, only when asked. */
function Offers({ household, kind, onUse }: { household: Household; kind: string; onUse: (value: string) => void }) {
  const offers = household.others.filter((o) => o.kind === kind && o.currency === "CAD");
  return offers.length ? <>{offers.map((o) => (
    <button key={o.name} type="button" className="block underline" onClick={() => onUse(o.value)}>Use {o.name} from Wealthfolio: {dollars(o.value)} on {o.date}</button>
  ))}</> : null;
}
