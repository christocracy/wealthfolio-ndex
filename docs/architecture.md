# Architecture assessment and plan

Assessed against Wealthfolio 3.14.1 (add-on SDK 3.14.1), December 2026.

## Verdict

The NDEX importer runs **entirely as an add-on. No change to Wealthfolio is needed**, so there is no fork to maintain. This was confirmed on a server built from the 3.14.1 release: PDF reading, import, transfer links, read-back, repeat import and undo all work inside the add-on sandbox.

Costs of that choice:

- Undo cannot remove accounts, because the SDK has no function for it. Empty accounts stay.
- Uninstalling the add-on deletes its import history and the retirement plan. Imported activities stay, but can no longer be undone as a batch.
- The add-on's records (at most about 250 KB each, although Wealthfolio's documentation says 1 MiB) sync between paired devices if you use Wealthfolio Connect.

The alternative was to extend Wealthfolio's own statement importer (`crates/statement-import`). It has no PDF reader, and would mean carrying a patch through every upstream release.

## What Wealthfolio already provides

| Need | Status in Wealthfolio | Plan |
| --- | --- | --- |
| Accounts, activities, holdings, cash, net worth | Complete | Reuse |
| Historical prices | Provided, from Yahoo and others | Reuse, and check against your trades |
| Exchange rates | Provided, but can be a day off | Reuse; month-end comparison uses the Bank of Canada |
| Splits, transfers, withholding tax, notional distributions | Complete | Reuse |
| Average cost | Per account only | Reuse; see limits below |
| TWR, IRR, benchmark comparison | Provided | Reuse, and check against NDEX |
| Simulated benchmark receiving the same cash flows | Partly: ignores dividends | In the separate Portfolio Comparison add-on |
| Portfolios (groups of accounts) | Provided, without an owner or tax treatment | Add-on keeps the owner of each account |
| Mortgage, property and other assets | Provided, read-only to add-ons | Copied into the plan when you ask |
| Retirement projection | Provided, not Canadian | Add-on for QPP, OAS and corporate accounts |
| CDA, GRIP, RDTOH balances | Missing | Add-on, entered by hand |
| MCP server with permissions | Provided. Add-ons cannot add tools to it | Reuse, plus a small local server for the add-on's results |

Likely core changes later: an adjusted cost base pooled across accounts. Wealthfolio names a `CANADA_ACB` profile and portfolio pooling, but its calculator refuses both today. An add-on cannot supply this to Wealthfolio's own gain figures.

## How an import works

```
PDF -> ingestion -> normalization -> reconciliation -> persistence -> Wealthfolio
```

- **`src/ingestion`** splits a PDF into reports and hands each to its own reader, which reads selectable text by position with pdf.js. No OCR or AI. Any text it cannot place is an error that blocks the import, except in the two gains reports, which are then left out.
- **`src/normalization`** turns rows into activities. It pairs transfers and currency conversions, joins withholding tax to its dividend, and tells apart two securities that share a ticker.
- **`src/reconciliation`** replays the activities, compares cash, units and book costs with the reports, and works out missing book costs. All arithmetic is decimal.
- **`src/valuation`** values the holdings on a date, and checks prices against trades and NDEX. It has no access to Wealthfolio or the network.
- **`src/performance`** calculates returns and fees. It has no access to Wealthfolio or the network.
- **`src/retirement`** holds the plan, mortgage, pensions, projection and stress tests. It has no access to Wealthfolio or the network.
- **`src/workflow`** works out which reports are due. It has no access to Wealthfolio or the network.
- **`src/analytics`** defines the file an assistant may read.
- **`src/mcp`** answers questions from that file. It is a separate program, not part of the add-on.
- **`src/persistence`** previews, imports, verifies, undoes, runs the monthly update, and gathers prices and rates. It is the only part that talks to Wealthfolio.
- **`src/ui`** holds the add-on's three pages.

### Decisions worth knowing

- **One Wealthfolio account per NDEX account.** NDEX keeps a separate cash ledger per currency, so balances stay directly comparable.
- **An account's currency comes from NDEX, never from what the account holds.** Most accounts come in a CAD and USD pair, with conversions between the two. Some, such as an RESP or FHSA, are a single account in CAD that also holds US securities. [They are booked in CAD](#us-securities-in-an-account-in-cad).
- **Fingerprints prevent duplicates.** Each row is identified by account, dates, code, security, units, amount and an occurrence count, so genuine repeats survive and overlapping reports do not import twice. Descriptions are left out when there is a ticker, because NDEX reprints old rows under new names.
- **The activity report goes by the day NDEX entered a booking.** It says "(Process Date)" under its period, but prints only trade and settlement dates. Its rows are in the order they were entered, so a row dated before the one above it was entered late: mostly by a few days, sometimes by three months. The add-on does not use that label. A row that reaches over the edge of its report tells which of the two dates counts, and so whether a newer report should still show an earlier activity. Until one does, the add-on expects that only when both dates lie before the newer report's end.
- **Every activity report starts on the first day already imported, or earlier.** One that starts later is refused. NDEX can cancel a trade months later under its old date, and a report that starts in between shows the cancellation without the trade. It can also be wrong without a sign. Equal rows are counted from the start of their report, so the second of two can pass for the first. Opening cash shows neither units that are missing nor a month in which everything that came in was invested. After a reinstall, which loses the records of earlier imports, a report counts as starting too late when it lacks an activity from before its first day. A report in which nothing is new still counts for the days it covers.
- **A report with shortened account numbers is refused.** NDEX can print only their last three digits. The accounts would then pass for new ones, and everything would come in a second time. How NDEX marks the digits it leaves out is not known. So a number counts as shortened when it contains a symbol, or has at most three characters behind any X. A report also counts as shortened when none of its accounts was imported before, but one of them ends like one that was. The gains reports are held against the activity report in the same way.
- **Nothing is imported unless everything reconciles.** The position report's own subtotals may differ by a cent per line, which is NDEX's rounding and is shown as such.
- **One PDF can hold any reports, in any order.** A report ends where the title or the period changes, or where the page numbers start again. The unrealized gains have no page numbers, so they end after their last total. NDEX prints the title of some reports on their first page only, so a page without one belongs to the unknown report before it. Unknown reports, covers and blank pages are named and left out. A report that lacks a page notices that by its page numbers or its totals.
- **Missing book costs are not invented.** A security that was transferred in without one is flagged, or its cost is [worked out from NDEX's gains reports](#how-missing-book-costs-are-found).
- **An import can be cut off,** for example when Wealthfolio locks or is closed. Its record is written first, with the accounts it covers and the figures it will replace, so it can always be undone. Importing the same reports again finishes it: missing activities are added, transfers are linked, and everything is verified. A newer report that covers the same accounts and dates does that too. Undoing the import that finished it opens it again. An undo that is cut off is marked before it removes anything, and can be repeated or reversed the same way. Until then every page that shows figures says that they may be incomplete, and no monthly result is saved. `tests/integration/cut-off.test.ts` cuts imports and undos off at every single call to Wealthfolio to prove this.
- **Edits are kept.** An activity you change in Wealthfolio is not overwritten. An edit that changes cash, units or the security, or that a later report contradicts, stops the next import, which names it. A note you wrote on an activity moves to the one that replaces it, also when NDEX cancels a trade and books the same kind again for the same day, account and security. New units go to the exchange you picked for their security.
- **The newer report wins:** the one that ends later, whenever NDEX printed it, or of two that end on the same day the one it printed last. A report shows what NDEX had entered by its last day, so a month that is exported again later still lacks the corrections entered since. One that was printed before its last day counts as if it ended on the day it was printed, and its month is asked for again. The newer one replaces what it corrects, such as a cancelled trade, and adds what an earlier one could not show yet: the other side of a transfer, a book cost, or units that were held before a split. An older report cannot bring back what a newer one corrected. When a newer one covers all of it, it is left out with a note. When only part of it is outdated, the import stops and asks for one report that covers both periods and all accounts. While the import of a newer one is not finished, an older one that contradicts it has to wait. The time inside the PDF tells which of two reports from the same day is newer. If nothing tells, and they contradict each other, the import stops. Of month-end figures and returns, those that NDEX printed last count.
- **Two listings are two securities.** NDEX prints only a ticker. The same one can be a Canadian listing in a CAD account and a US listing in a USD account. How NDEX books it shows which: US withholding tax or a conversion to CAD means the US one, a Canadian distribution or a trade without conversion the Canadian one. Until then the position report in the same import decides. Without one the add-on assumes the Canadian listing and says so. A wrong guess is noticed later, and that import then says what to do. Units that move from one listing to the other stay inside the household. Wealthfolio cannot link them, because it links only transfers of the same security.
- **Transfers are linked as NDEX states them.** While importing, Wealthfolio links transfers itself, by day and amount alone. Among equal ones it can take the wrong ones, and the add-on then takes those apart and links the right ones. It links equal ones only when it makes no difference which. Units take their cost along, so when two accounts each sent the same number and one lot arrived, or one was sent and two arrived, none is linked. Two sides that belong together stay together, also when a later report lacks the account of one of them. It never touches a link you made. Wealthfolio deletes both sides of a linked transfer, so an import or undo that would delete an activity of yours that way is refused.
- **An archived account stops returns, and imports that list it.** Add-ons cannot read it. Money you moved there would look like a loss elsewhere, and importing again would create the account twice. The Retirement page goes on without it and says so, as Wealthfolio's own net worth does.
- **Accounts are recognized by what was imported into them,** not by their name or number, so you can change both. Activities you move to another account stop an import, because their accounts would no longer match NDEX's.
- **A split has one ratio.** NDEX prints the units each account got, in whole units. 25 units become 37 in a 3-for-2 split, which looks like 1.48. The add-on looks for the simplest ratio that explains every account, and uses it to correct older prices. Units stay as NDEX prints them.
- **NDEX's own returns are stored apart** and never mixed with Wealthfolio's.

## How missing book costs are found

NDEX's Realized Gain and Loss Report prints what the units of every sale had cost. Its Unrealized Gain and Loss Report prints the same for the units each account still holds. Both follow one rule: the weighted average of everything the account paid for the security, with commissions and without reinvested distributions. So the cost of a transfer that arrived without one follows from any of these figures in which it is the only transfer.

- **A sale is matched exactly.** The report prints no ticker, but its book value and gain add up to the cash of the sale in the activity report, to the cent. Account, settlement date, units and currency have to match too.
- **Every position is followed** through purchases, splits, sales and transfers between your accounts, by day and in the order NDEX lists them.
- **A figure with two transfers in it settles neither,** even when the cost of one is known. NDEX can correct a cost in one report and not in the other, and that difference would end up in the wrong transfer.
- **The reports have to agree on what is held.** NDEX's averages may count bookings that it entered after the last day of the report. The real reports do not tell. So both gains reports have to end on the activity report's last day, and list the same units as the activities add up to. A security for which they do not is left open. So is one with a cost correction that belongs to no transfer.
- **A newer figure that contradicts a cost replaces it.** A price that NDEX corrects after the last day, for the same units, goes unnoticed in that month. The next gains reports put it right, so they belong in every import.
- **The figures have to settle it.** NDEX rounds an average to four decimals and an amount to the cent, which matters when the transfer is a small part of a large position. All figures that include it have to agree within that rounding, and it may not make more than 0.1% of the cost. A cost that was settled in an earlier import can be off by as much, and that is allowed for as well.
- **It is marked.** The activity keeps the report, page and file hash its cost came from. A cost that the activity report prints outranks one that was worked out, and one you entered outranks both. Of two that are equally certain, the one from the newer report counts. A transfer that you linked to another account of yours in Wealthfolio takes its cost from there, so it is left alone.
- **All other printed costs, units and values are compared.** These three groups of checks are for information: an import can do without these reports, so a difference does not stop it.

On the real reports this settled every missing cost, and the rebuilt cost of all but one of the printed sales and holdings was within 2 cents. The one that differs is a security whose cost NDEX corrected in its activity report but not in its gains report.

Not covered: units held before the report's first day, transfers between accounts in different currencies, because NDEX does not say which rate it uses, and units sold short.

## US securities in an account in CAD

An RESP or FHSA can hold US securities without a USD account beside it. In the real reports, every booking of such an account is in CAD, and its opening cash plus those rows gives its closing cash to the cent. There is no conversion row (`FX`) and no USD balance, not even for a day.

| Booking | How NDEX shows it |
| --- | --- |
| Purchase, sale | One amount in CAD, commission included. The text gives NDEX's own rate: `CONV TO CAD @40.00 %US PR` means 1.4000. Every trade is converted on its own, also a purchase and a sale of the same day |
| US dividend, withholding tax | Two rows in CAD, `DIVFI` and `DIVWT`. Only some print their rate, as `CONVERT TO CAD @ 1.39000` |
| Interest from a US bond fund | One row in CAD, without tax |
| Reinvested distribution | Two rows in CAD that cancel out. Seen for Canadian funds only |
| Return of capital | Not shown apart. No code or text in the reports names it |

So the add-on books the CAD amount as it is printed, with CAD as the currency of the activity and no exchange rate. That keeps three things right:

- **Cash.** Wealthfolio settles a trade in the account's currency when it gets a rate, but keeps a dividend in the activity's own currency. Booked in USD, dividends would pile up as USD cash that NDEX does not have.
- **Book cost.** Wealthfolio keeps the CAD cost of every purchase, so a later rate does not change it, and it equals NDEX's.
- **Value.** The price is in USD and is converted once, on the day of the value.

**The average cost in USD differs a little.** To show one, Wealthfolio converts the CAD cost back at the market rate of the purchase day. NDEX uses its own rate, which was about 0.75% above the Bank of Canada's for purchases and 0.6% to 0.8% below it for sales. The book cost in CAD, and so the gain in CAD, is not affected. NDEX's rate stays in the text of every imported trade.

The import screen proves this for every account under "Value of each holding": rebuilt units, at the position report's price and rate, against the unrealized gains of the same day. It is left out when the reports are from different days.

## Why NDEX shows two different returns

The summary page says service fees are treated as withdrawals, so its returns are before fees. The monthly report is after fees. Adding each month's fees back to the monthly returns brings every period within 0.05 percentage points of the summary. The import screen shows both, plus this estimate, and adjusts neither. The next section replaces the estimate with an exact explanation.

## How month-end values are checked

Three separate checks, so that a difference can be traced to its cause:

1. **Units and cash.** The position report prints its own prices and rate. Holdings rebuilt from the activities, at those prices, must give NDEX's total. One cent for each printed line is allowed, because NDEX rounds the lines before adding them up.
2. **Prices.** Every trade is compared with that day's lowest and highest price. More than 1% outside is flagged.
3. **Month-ends.** Holdings are valued at closing prices and compared with NDEX. Nothing is adjusted to make them agree.

What the real reports showed:

- NDEX values the last business day of the month, by trade date.
- **NDEX's prices are not quite closing prices.** On the one date it prints them, all were at or slightly below the close, by up to 1.3%. Its monthly report prints no prices, so small month-end differences cannot be traced to a security.
- **Yahoo's daily USD/CAD "close" is taken near the start of the day.** The Bank of Canada's rate was closer to NDEX's. This is why the comparison uses it, and why Wealthfolio's own totals differ slightly.
- **Yahoo rescales old prices for events the reports do not show.** Wealthfolio corrects for this only if a Split is recorded, so the add-on flags the security and leaves the entry to you.

## How returns are calculated

| Topic | Treatment |
| --- | --- |
| Daily value | Units and cash from your activities, by trade date, at closing prices and Bank of Canada rates |
| Deposits and withdrawals | Only cash or securities crossing the household boundary. Moves between your own accounts do not count |
| Timing | A flow counts from the close of its day, or of the next trading day. On a weekend or holiday that ends a month or the reports, it counts that day, so that a month's flows and closing value agree |
| Securities transferred in | Counted as a deposit at that day's market value |
| Time-weighted return | Daily returns linked together |
| Money-weighted return (XIRR) | The yearly rate that makes the dated flows grow to the final value, over 365-day years |
| Dividends | Part of the return, net of tax withheld |
| Fees | A cost in "after fees". Added back on their day in "before fees", with GST and QST |
| Yearly rates | Shown only for a year or more |
| Missing price or rate | The one before is used, up to a week old. That covers weekends and holidays. After more than four days, the page names the security. After a week, the calculation stops. Days on which nothing you held has a price are left out, and named too |

### What NDEX does

NDEX calls its return time-weighted. **Its figures match the Modified Dietz method**, applied to each month: the month's gain divided by the opening value plus each flow weighted by the days left. Repeating that with NDEX's own month-end values and the imported flows gives every monthly return in the real reports, within 0.01 percentage points of rounding.

Counting all fees and their sales tax as withdrawals on their actual dates then gives every figure on NDEX's before-fees summary, within 0.02 points. So the two sets of returns differ only by fees.

The calculated returns use daily values instead, so they differ from NDEX a little each month. The two causes are the method and NDEX's slightly lower prices. The NDEX Returns & Fees page shows the difference and does not adjust either figure. It compares a month or a period only when prices and transactions reach both its ends. A single weekday without a price can be a holiday, so it does not count as missing. When no return report covers a whole period, NDEX's return after fees is left out for it.

## How the retirement projection works

The projection moves month by month from today to the plan's last age, in decimal arithmetic. There is no randomness, so the same plan always gives the same answer. Each month, in order: growth, contributions, mortgage, house sale, then pensions and withdrawals.

| Topic | Treatment |
| --- | --- |
| Starting values | Wealthfolio's own current value of each account, in CAD. An account without a complete value stops the calculation |
| Ownership | Chosen by you. A company cannot own a registered account, and a TFSA, RRSP or FHSA cannot be joint |
| Kinds of money | Companies, RRSP and FHSA, non-registered, TFSA. Each has its own flat tax rate. An RESP counts only in net worth |
| Growth | Return less fees, then less tax on growth. Losses get no tax relief |
| Spending | An after-tax amount before and after the house sale, or a share of the portfolio at retirement before tax. Both rise with inflation |
| Withdrawals | From one kind of money after another, starting with the one you choose |
| Mortgage | Fixed rates compound twice a year, variable rates monthly. A new rate changes the payment and keeps the end date |
| Before retirement | Your income pays the mortgage. Lump sums come from the portfolio |
| House sale | Selling costs, mortgage and next home are paid, and the rest is invested. The gain is assumed tax-free |
| Spending it could support | The highest level amount, in steps of $100 a year, that lasts to the plan's end |

### Pensions

- **QPP** loses 0.5% to 0.6% for each month before 65, depending on its size, and gains 0.7% for each month after, until 72. This gives Retraite Québec's published 2027 maximums at 60, 65 and 72. Its formula compares the base plan alone with that plan's maximum. The add-on compares the whole pension, the figure people have, which can move an early pension slightly.
- **OAS** gains 0.6% for each month from 65 to 70, and 10% at 75. Each year in Canada after 18 gives 1/40, with at least 10 years. This gives Service Canada's published amounts for October to December 2026.
- **OAS recovery tax** is not calculated. The page warns when income per person could pass the threshold, and you enter the share you expect to repay.

The published figures are in `FIGURES` in `src/retirement/pensions.ts`, with their dates. OAS changes every quarter and QPP every January.

### Stress tests

"Bad years first" and "same bad years last" use the same returns in opposite orders, with the same average as the plan. The difference between them is the effect of timing alone. The other tests are a crash without a rebound, returns 2 points lower, inflation 2 points higher, and never selling the house. They are chosen cases, not probabilities.

### Where the starting values come from

Investment return, inflation and house growth follow the 2026 projection guidelines of FP Canada and the Institute of Financial Planning, for 60% equities and 40% fixed income. **Tax rates have no source: they are placeholders,** and the page says so until you change them.

### How it was checked

- Known answers: published Canadian mortgage payments, QPP and OAS amounts, and cases simple enough to work out by hand.
- Every dollar of every year is accounted for.
- A second version of the projection, written separately in another language, agreed to the cent in 13 scenarios.
- On the real reports, Wealthfolio's account values were within 0.3% of the add-on's own final value. The two are priced on different days.

## How the monthly update works

After an import, four steps run in order: prices, month-ends, returns, retirement. One failing does not stop the others, and none changes an account or activity.

- **Finished does not mean complete.** Wealthfolio announces that a refresh has finished even when a price provider sent nothing. So the add-on checks that every security you hold has a price from the last weekday covered or later, and that every one you sold has prices at all. It names those still missing.
- **Waiting for the right job.** Wealthfolio does one job at a time, and starts some by itself. It announces when a download starts and when the calculation after it ends, but not whose it was. The add-on ignores an end whose start it did not see. While prices are late, it waits as long as something still happens, for three minutes at most, and half a minute more after the last sign of life. Then it goes on and says what was missing.
- **A known gap is not news.** A month that differs from NDEX by less than 0.5% needs a look once. Later updates only list it. If another day is compared, because the month's last prices have come since, it needs a look again. Days without a market price are treated the same way.
- **Records are kept as they were.** Each update saves its main figures, one record for each import and day covered. The page shows the newest for each day. Undoing an import brings back the one before it. If an earlier value has since moved by more than 0.1%, the page says so.
- **Dates to export.** The activity and return reports start on the first day already imported every time. An activity report that starts later is refused. A return report for the last month alone would leave a gap where a month was skipped. The activity, position and realized gains reports end on NDEX's "Current Date", because the unrealized gains have no dates to choose and end there too.

There is no automatic download. NDEX offers none, and signing in for you would mean storing your password.

## How an assistant gets read-only access

Wealthfolio has its own MCP server, with tokens limited to chosen data. It covers accounts, holdings and net worth, so none of that is rebuilt here. Tested on 3.14.1: a token with read permissions offers only read-only tools, a tool that writes is refused, and so is a call without a token.

It cannot reach the add-on's results, because an add-on cannot add tools and no tool reads add-on storage. The options were:

| Option | Why, or why not |
| --- | --- |
| **A file you save, read by a small local server (chosen)** | Needs no password, network or change to Wealthfolio. You decide when it is updated and can read it yourself. Costs a few clicks a month |
| Read Wealthfolio's database directly | Its own rules forbid it, and an update could break it |
| Read through its web interface | Needs a login that can also write. The Mac app has none |
| Add a tool to Wealthfolio | The smallest core change would be one tool that returns a file published by an add-on. It would save those clicks, but means maintaining a fork |

The server opens the file for reading only, contacts nothing, and marks every tool as read-only. Changed assumptions are checked like those on the retirement page and are never saved.

## If NDEX offers CSV or API access

PDF is a stopgap, because NDEX's CSV export does not work at the moment. Only `src/ingestion` knows about PDF. It hands over plain report data (`src/ingestion/types.ts`), and every match, check and calculation starts from that. Another source needs its own reader there. The rest can stay if the source gives:

- **For each account:** its number, its currency, and its cash at the start and the end with their dates. The main check is that opening cash plus every row equals closing cash.
- **For each row:** trade and settlement date, NDEX's short code, ticker, signed units, signed amount, and the description.
- **For book costs, if it has them:** for each sale its settlement date, units, book value and gain, and for each holding its units and book value, with the currency of each.
- **For each report:** its period, and when it was made, because the newest one wins. Without that, a report that corrects an earlier one is refused, and only the same file can finish an import that was cut off.

**Rows imported from PDFs have to be recognized.** Their fingerprints use the values above, and the description only when there is no ticker. If a new source writes one of them differently, an overlapping import stops, because earlier activities seem to be missing from the report. Nothing is imported twice, but the fingerprint then has to be adapted first.

## Limits

- **The analytics file is as fresh as your last save.** Every answer carries its dates, and warns after 45 days.
- **No real tax rules.** Brackets, dividend credits, corporate refunds, the capital dividend account, income splitting, RRIF minimum withdrawals and TFSA room are left out. Tax after a death is a flat estimate, without probate.
- **QPP is taken as you enter it.** Retiring early lowers it, because years without contributions count.
- **Gains, attribution by security and currency effects are not calculated here.** Wealthfolio shows gains from the book costs it has.
- **A small holding can hide a split's ratio.** 99 units that become 9 fit 1 for 11 as well as 1 for 10, and NDEX prints only units. A wrong guess leaves prices from before the split wrong. The add-on then says that they disagree with your trades.
- **Wealthfolio's own totals use its own rates.** The add-on's comparison does not change them.
- **Average cost is per account.** Canadian rules pool identical property across a taxpayer's non-registered accounts, so gains here are not tax figures.
- **Wealthfolio skips a purchase it cannot convert.** A US security bought in a CAD account needs a USD/CAD rate. Without one, holdings are wrong until rates are downloaded, although the activities are saved correctly.
- **The position report has no account detail,** so units are proven for the household, and per account against printed rows. NDEX's unrealized gains list every account and are compared when they are in the import.
- **Dates assume a time zone in the Americas.**

## Plan

1. **Import and reconcile (done).** A reader for each report, normalization, preview, reconciliation, undo.
2. **Portfolio reconstruction (done).** Prices checked against trades, Bank of Canada rates, month-end values compared with NDEX, and book costs from its gains reports.
3. **Performance (done, except gains).** TWR and XIRR checked against NDEX, and fees. Simulated benchmarks moved to the Portfolio Comparison add-on in 0.6.0.
4. **Canadian retirement dashboard (done).** Owners, corporate balances entered by hand, mortgage, QPP, OAS, projection and stress tests, all from editable assumptions.
5. **Monthly routine and read-only MCP access (done).** Reports due, one import followed by every recalculation, a record of each update, and a local MCP server for the results.
6. **A better source than PDF (waiting for NDEX).** CSV once its export works, or an API if NDEX offers one. See [above](#if-ndex-offers-csv-or-api-access).

Still needed: the facts only you can supply on the retirement page, starting with who owns each account.

Two NDEX reports have no reader yet. **Charges and Compensation** shows the commission of every trade, also of purchases, and the custody and advice fees with GST for each account. **Cascading Returns** shows returns before fees for the household and each of its portfolios, over up to three years and since inception, next to three indexes. NDEX prints both as PDF only.
