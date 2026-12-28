import { Alert, AlertDescription, Button, Card, CardContent } from "@wealthfolio/ui";
import Decimal from "decimal.js";
import { useState, type ReactNode } from "react";
import type { Household, RetirementResult } from "../persistence/retirement-service";
import { monthName } from "../retirement/months";
import { FIGURES } from "../retirement/pensions";
import { stillExamples, type Owner } from "../retirement/plan";
import type { MonthPoint, Projection } from "../retirement/projection";
import { dollars, figure } from "./format";
import { Details, Grid, Section } from "./layout";
import { CHART_COLORS, LineChart, type Line } from "./line-chart";

const money = (v: Decimal.Value) => dollars(new Decimal(v).toFixed(2));
const ageAt = (birthMonth: string, month: number) => Math.floor((month - Number(birthMonth.slice(0, 4)) * 12 - Number(birthMonth.slice(5)) + 1) / 12);

function Figure({ label, value, note }: { label: string; value: string; note?: ReactNode }) {
  return (
    <Card><CardContent className="p-4">
      <p className="text-muted-foreground text-sm">{label}</p>
      <p className="text-xl font-semibold" style={{ fontVariantNumeric: "tabular-nums" }}>{value}</p>
      {note && <p className="text-muted-foreground text-xs">{note}</p>}
    </CardContent></Card>
  );
}

function Toggle<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map(([v, name]) => (
        <Button key={v} size="sm" variant={value === v ? "default" : "outline"} aria-pressed={value === v} onClick={() => onChange(v)}>{name}</Button>
      ))}
    </div>
  );
}

export function RetirementView({ household, result: r }: { household: Household; result: RetirementResult }) {
  const { plan } = household;
  const base = r.scenarios[0]!;
  const p = base.projection;
  const lasts = (x: Projection) => (x.runsOut === null ? `Past ${plan.planToAge}` : `Age ${ageAt(plan.birthMonth, x.runsOut)}`);
  const examples = stillExamples(plan);
  const retiredAt = p.atRetirement;
  return (
    <>
      {examples.length > 0 && (
        <Alert><AlertDescription>
          These assumptions still hold example values, not yours: {examples.join(", ")}. The results depend on them.
        </AlertDescription></Alert>
      )}
      {r.oasAtRisk.length > 0 && (
        <Alert><AlertDescription>
          From {r.oasAtRisk[0]}, income per person could pass {figure(FIGURES.oasThreshold)}, where OAS starts to be repaid. The plan counts the full pension. Enter the share you expect to repay.
        </AlertDescription></Alert>
      )}
      <div className="grid gap-4 md:grid-cols-3">
        <Figure label="Net worth" value={money(r.netWorth)} note={`House ${money(r.home)}, mortgage ${money(r.mortgage)}`} />
        <Figure label="Investments" value={money(r.wealth.total)} note={`${money(r.wealth.corporate)} of it in companies`} />
        <Figure label="Investments after estimated tax" value={money(r.wealth.afterTax)} note={`If you took it all out at your chosen rates${Number(r.wealth.resp) ? ", without the RESP" : ""}`} />
        <Figure label={`Investments at retirement, ${monthName(p.retirementMonth)}`} value={money(retiredAt.investments.div(retiredAt.prices))} note="In today's dollars" />
        <Figure label="Money lasts" value={lasts(p)} note={p.runsOut === null ? "Under your plan, with even returns" : `Runs short in ${monthName(p.runsOut)}`} />
        <Figure label="Spending it could support" value={base.affordable === null ? "None" : `${money(base.affordable)} a year`} note={`After tax, to age ${plan.planToAge}, in today's dollars`} />
      </div>
      <Wealth household={household} result={r} />
      <Balances household={household} />
      <Future household={household} result={r} />
      <Stress result={r} lasts={lasts} planToAge={plan.planToAge} />
      <MortgageSection result={r} plan={plan} start={household.start} />
      <Pensions result={r} planToAge={plan.planToAge} />
      <Years p={p} />
      <Method />
    </>
  );
}

function Wealth({ household, result: r }: { household: Household; result: RetirementResult }) {
  const [owner, setOwner] = useState<Owner | "all">("all");
  const shown = r.wealth.byOwner.filter((o) => owner === "all" || o.owner === owner);
  const accounts = household.accounts.filter((a) => a.owner && a.value !== null && Number(a.value) !== 0 && (owner === "all" || a.owner === owner));
  const uncounted = household.others.filter((o) => !(o.kind === "property" && Number(household.plan.homeValue) > 0) && !(o.kind === "liability" && Number(household.plan.mortgageBalance) > 0));
  return (
    <Section title="Who owns what" text="Investments at market value, before any tax on taking them out.">
      <Toggle value={owner} onChange={setOwner} options={[["all", "Everyone"], ...r.wealth.byOwner.map((o): [Owner, string] => [o.owner, o.owner])]} />
      <Grid head={["Owner", "Account type", "Worth"]} rows={[
        ...shown.flatMap((o) => o.parts.map((x, i) => [i ? "" : o.owner, x.registration, money(x.value)])),
        [<strong key="t">Total</strong>, "", <strong key="v">{money(shown.reduce((s, o) => s.plus(o.total), new Decimal(0)))}</strong>],
      ]} />
      <Details title="Each account">
        <Grid head={["Account", "Owner", "Type", "Worth"]} rows={accounts.map((a) => [a.name, a.owner, a.registration, money(a.value!)])} />
      </Details>
      {uncounted.length > 0 && (
        <p className="text-muted-foreground text-sm">
          Recorded in Wealthfolio but not counted here: {uncounted.map((o) => `${o.name} (${money(o.value)} ${o.currency})`).join(", ")}.
        </p>
      )}
    </Section>
  );
}

function Balances({ household }: { household: Household }) {
  const list = [...household.plan.balances].sort((a, b) => b.asOf.localeCompare(a.asOf) || a.owner.localeCompare(b.owner));
  if (!list.length) return null;
  return (
    <Section title="Corporate tax balances" text="As you entered them. They are not checked, and no figure on this page uses them.">
      <Grid head={["Company", "As of", "CDA", "GRIP", "Eligible RDTOH", "Non-eligible RDTOH"]}
        rows={list.map((b) => [b.owner, b.asOf, figure(b.cda), figure(b.grip), figure(b.eligibleRdtoh), figure(b.nonEligibleRdtoh)])} />
    </Section>
  );
}

type Dollars = "today" | "future";
const DOLLARS: [Dollars, string][] = [["today", "Today's dollars"], ["future", "Future dollars"]];
const inDollars = (kind: Dollars, v: Decimal, m: MonthPoint) => (kind === "today" ? v.div(m.prices) : v).toFixed(0);

function Future({ household, result: r }: { household: Household; result: RetirementResult }) {
  const [kind, setKind] = useState<Dollars>("today");
  const [range, setRange] = useState<"10" | "20" | "all">("all");
  const { months: every, end } = r.scenarios[0]!.projection;
  const months = range === "all" ? every : every.slice(0, Number(range) * 12 + 1);
  const line = (id: string, name: string, color: string, of: (m: MonthPoint) => Decimal, dashed = false): Line =>
    ({ id, name, color, dashed, values: months.map((m) => inDollars(kind, of(m), m)) });
  const hasHome = Number(household.plan.homeValue) > 0;
  return (
    <Section title="Projection" text="Your plan with the same return every year. Real markets will not be this smooth, so read it with the stress tests.">
      <div className="flex flex-wrap gap-4">
        <Toggle value={kind} onChange={setKind} options={DOLLARS} />
        <Toggle value={range} onChange={setRange} options={[["10", "10 years"], ["20", "20 years"], ["all", "Whole plan"]]} />
      </div>
      <LineChart dates={months.map((m) => `${monthName(m.month)}-01`)} label="Projected investments and net worth. The table by year holds the figures." lines={[
        line("investments", "Investments", "--ndex-own", (m) => m.investments),
        ...(hasHome ? [line("net", "Net worth", CHART_COLORS[0]!, (m) => m.netWorth)] : []),
        line("in", "Today's portfolio plus contributions", "--ndex-muted", (m) => m.contributed, true),
      ]} />
      <Grid head={["Milestone", "Investments so far", "Investments reach it", "In today's dollars", "Net worth reaches it"]}
        rows={r.milestones.map((m) => [money(m.target), `${Decimal.min(100, every[0]!.investments.div(m.target).times(100)).toFixed(0)}%`, m.investments ?? "Not reached", m.investmentsToday ?? "Not reached", m.netWorth ?? "Not reached"])} />
      <p className="text-sm">
        At age {household.plan.planToAge}, the estate would be {money(end.estate.div(end.prices))} in today's dollars, or about {money(end.estateAfterTax.div(end.prices))} after your chosen tax rates.
      </p>
    </Section>
  );
}

function Stress({ result: r, lasts, planToAge }: { result: RetirementResult; lasts: (p: Projection) => string; planToAge: string }) {
  const [shown, setShown] = useState<string[]>(["bad-first", "bad-last", "crash"].filter((id) => r.scenarios.some((s) => s.id === id)));
  const options = r.scenarios.slice(1);
  const slots = shown.slice(0, 3);
  const base = r.scenarios[0]!.projection;
  const from = Math.max(0, base.months.indexOf(base.atRetirement));
  const values = (p: Projection) => p.months.slice(from).map((m) => inDollars("today", m.investments, m));
  return (
    <Section title="Stress tests" text="The same plan under worse conditions. The two rows with the same bad years show how much depends on when they come.">
      <Grid head={["Scenario", "Money lasts", `Left at ${planToAge}`, "Estate after tax", "Spending it could support"]}
        rows={r.scenarios.map((s) => {
          const { end } = s.projection;
          const on = shown.includes(s.id);
          return [
            <span key="n" className="block" style={{ whiteSpace: "normal" }}>
              {s.id === "base" ? <strong>{s.name}</strong> : (
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={on} disabled={!on && shown.length >= 3} aria-label={`Show ${s.name} on the chart`}
                    onChange={() => setShown(on ? shown.filter((x) => x !== s.id) : [...shown, s.id])} />{s.name}
                </label>)}
              <span className="text-muted-foreground block text-xs">{s.detail}</span>
            </span>,
            lasts(s.projection), money(end.investments.div(end.prices)), money(end.estateAfterTax.div(end.prices)), s.affordable === null ? "None" : `${money(s.affordable)} a year`,
          ];
        })} />
      <p className="text-muted-foreground text-sm">Amounts are in today's dollars. "Money lasts" counts investments only, not the house. Tick up to three to see them from retirement on.</p>
      <LineChart dates={base.months.slice(from).map((m) => `${monthName(m.month)}-01`)} label="Investments in today's dollars under each scenario. The table above holds the results." lines={[
        { id: "base", name: "Your plan", color: "--ndex-own", values: values(base) },
        ...options.filter((s) => slots.includes(s.id)).map((s) => ({ id: s.id, name: s.name, color: CHART_COLORS[slots.indexOf(s.id)]!, values: values(s.projection) })),
      ]} />
    </Section>
  );
}

function MortgageSection({ result: r, plan, start }: { result: RetirementResult; plan: Household["plan"]; start: string }) {
  if (!r.mortgages.length) return null;
  const sale = Boolean(plan.saleMonth);
  return (
    <Section title="Mortgage" text="Fixed rates compound twice a year, as Canadian law requires. A new rate changes the payment, not the end date.">
      <Grid head={["Scenario", plan.renewalMonth > start ? "Payment after renewal" : "Payment", sale ? "Interest until the sale" : "Interest left to pay", ...(sale ? ["Balance at the sale"] : []), "Last payment without a sale"]}
        rows={r.mortgages.map((m) => [m.name, figure(m.payment), money(m.interest), ...(sale ? [money(m.balanceAtSale!)] : []), m.lastPayment])} />
    </Section>
  );
}

function Pensions({ result: r, planToAge }: { result: RetirementResult; planToAge: string }) {
  return (
    <Section title="When to start QPP and OAS" text={`Monthly pension for life, and the total received by age ${planToAge}. In today's dollars, before tax.`}>
      <div className="grid gap-4 md:grid-cols-2">
        {r.pensions.flatMap((p) => ([["QPP", p.qpp], ["OAS", p.oas]] as const).map(([name, list]) => (
          <Grid key={p.person + name} head={[`${p.person}: ${name} from age`, "Per month", "Total"]}
            rows={list.some((o) => Number(o.monthly) > 0) ? list.map((o) => [String(o.age), figure(o.monthly), dollars(o.total)]) : [["", `Enter the ${name} pension to compare ages.`]]} />
        )))}
      </div>
    </Section>
  );
}

const Years = ({ p }: { p: Projection }) => (
  <Details title="Your plan, year by year">
    <Grid head={["Year", "Age", "Start", "Contributions", "Returns", "House sale", "Pension saved", "Withdrawn", "End", "Tax", "Pensions after tax", "Spending", "Mortgage paid", "Short by", "House", "Mortgage"]}
      rows={p.years.map((y) => [String(y.year), String(y.age), ...[y.opening, y.contributions, y.returns, y.houseSale, y.saved, y.withdrawn.neg(), y.closing, y.tax, y.pensions, y.spending, y.mortgagePaid, y.unmet, y.home, y.mortgage].map((v) => money(v.toDecimalPlaces(0).isZero() ? 0 : v))])} />
    <p className="text-muted-foreground text-sm">In each year's own dollars. Start, contributions, returns, house sale, pension saved and withdrawals add up to the end.</p>
  </Details>
);

const Method = () => (
  <Details title="How these figures are calculated">
    <ul className="list-disc space-y-1 text-sm" style={{ paddingLeft: 20 }}>
      <li>Taxes are the flat rates you chose. This is not a tax calculation: brackets, dividend credits, corporate refunds, RRIF minimums and TFSA room are left out.</li>
      <li>Each month adds growth and contributions, then pays the mortgage, spending and lump sums from pensions first and investments second.</li>
      <li>Before retirement, the mortgage is assumed to be paid from your income. Lump sums always come from the portfolio.</li>
      <li>Fees come off the return, then tax on growth. Losses get no tax relief.</li>
      <li>When the house is sold, what is left goes into non-registered investments. The gain is assumed tax-free, as for a principal residence.</li>
      <li>QPP loses 0.5% to 0.6% for each month before 65 and gains 0.7% for each month after, until 72. OAS gains 0.6% a month from 65 to 70 and 10% at 75. Both rise with inflation.</li>
      <li>An RESP counts in net worth but not as retirement money. An FHSA is taxed like an RRSP.</li>
      <li>The stress tests are chosen cases, not probabilities.</li>
    </ul>
  </Details>
);
