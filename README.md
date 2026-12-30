# NDEX Importer for Wealthfolio

Imports PDF reports from NDEX Systems (f-engine) into [Wealthfolio](https://wealthfolio.app) each month, checks them against the balances NDEX prints, rebuilds month-end values from market prices, calculates your returns, compares your portfolio with simulated benchmarks, and projects your retirement. Imports can be undone. An AI assistant can read the results, if you set that up.

It reads the Client Activity Report, the Household Monthly Rate of Return Report, the position report, the Rate of Return (ROR) summary, and the Realized and Unrealized Gain and Loss Reports. **NDEX can put them all in one PDF,** in any order. A report that the add-on cannot read, such as Charges and Compensation, is named and left out. The PDFs are read inside the add-on and never leave your computer.

## What goes online

- **Wealthfolio** looks up prices, so it sends your tickers (not amounts) to its price providers. It also asks wealthfolio.app for updates. When you open Settings, then Add-ons, that includes the name and version of each add-on you installed.
- **The add-on** contacts two hosts, each only after you approve it:
  - `www.bankofcanada.ca` for USD/CAD rates. It sends a date range.
  - `query1.finance.yahoo.com` for benchmark prices and dividends. It sends benchmark tickers and a date range, never your holdings.
- **An AI assistant,** only if you connect one, sends whatever it reads to the company that runs it. See [Ask an AI assistant](#ask-an-ai-assistant).

You approve the two hosts when you install the add-on. To change that later, open Settings, then Add-ons, point at NDEX Importer and choose the eye icon (**View permissions**). Tick or untick them and save. Installing a new version clears the approvals, so tick them again.

## Build and install

Needs Node 22 or later and pnpm. On the Mac, reading PDFs needs Safari 17.4 or later, because Wealthfolio uses Safari's engine.

```bash
pnpm install
```

```bash
pnpm run package
```

In Wealthfolio:

1. The first time you open it, choose your region first, then check that the currency is CAD. The region can change it, and the retirement page needs CAD.
2. Open Settings, then Add-ons, and choose **Install from file**. It is a plus icon once you have another add-on.
3. Pick `dist/ndex-importer-0.5.6.zip`, tick both boxes under **Network hosts**, and choose **Approve & install**. Wealthfolio warns about extensive access, because the add-on reads and writes your accounts.

To update, install the new zip over the old version. **Do not remove the add-on first.** That deletes its import history, so earlier imports can no longer be undone, and your retirement plan.

**Wealthfolio offers updates of its own.** This add-on was tested with Wealthfolio 3.14.1. Choose **Remind me later** until the add-on has been tested with the new version. To stop the question, open Settings, then General, and switch off **Enable automatic update checks**.

To run Wealthfolio in Docker, follow its own `compose.yml`, which requires a secret key and a password. Bind it to `127.0.0.1` to keep it on your computer.

## Every month

1. Open **NDEX Importer** from the add-ons menu in the sidebar. It lists the reports to export from NDEX, with their dates, and shows when a month is ready. Reports that you export before that are asked for again. The first time, start the Client Activity Report on the day your accounts were opened, and the Monthly Rate of Return Report in that month. **Both start there every time after,** so a correction always comes with the trade it corrects, and no month is left out. What you imported before is recognized and stays. An activity report that starts later is refused.
2. Export them as PDF, in one file or several, and drop them in together. Leave the activity report on **Account Currency** and **Process Date**, and the return and position reports in Canadian dollars. Keep **Display closed accounts** and **Display accounts with zero (0) balances** ticked. Never tick **Display confidential client/account Ids**: a report with shortened account numbers is refused. The activity and position reports must end on the same day, or the household's units and cash cannot be checked. They do if you leave their end on **Current Date**, which is the last business day that NDEX has finished.

   Best added every month, although an import works without them: the Realized and Unrealized Gain and Loss Reports. They [fill in book costs](#book-costs-of-securities-that-were-transferred-in), and their figures for each account are compared with yours. Start the realized gains on the same day as the activity report, and leave their end on **Current Date** too. The unrealized gains have no dates to choose, and end there by themselves.
3. Read the preview. The import stays disabled while a figure disagrees. Two things do not stop it: a check that was left out, which starts with "Not checked", and a difference from the two optional reports.
4. Import, and keep the window open until the results appear. The add-on reads everything back and compares it with NDEX again.

The rest runs by itself. It refreshes prices, compares month-ends with NDEX, recalculates returns and benchmarks, and updates the retirement plan. You see what changed since the last update, split into money added and gains. Each step shows whether it finished or needs a look. The first time, older months may need a look, the change is counted from the month-end before, and the retirement plan is skipped until you have filled it in. A step that fails does not undo the import: fix the cause, then update again.

If Wealthfolio already holds data, back it up before the first import. **After the first import, leave it open and online for a few more minutes.** It then looks up each security's asset class, sector and region, and does that only once. If it is interrupted, choose **Add classifications** on the security's page. Then make a backup: open Settings, then Backup & export, and choose **Back up now**. Wealthfolio makes none by itself.

If an import is cut off, drop the same reports in again to finish it, or undo it. An undo that is cut off can be repeated.

**If your Wealthfolio profile has a password,** it locks after five minutes without a click or key press outside the add-on's page, and whenever the Mac sleeps, its screen is locked or another user is switched to. That stops an import or update, and you lose changes on the Retirement page that you have not saved. During long work, click Wealthfolio's sidebar now and then.

**Past updates** keeps the main figures of the last update for each day your figures reached, as they were at the time.

NDEX has no way to send reports by itself, so exporting them stays a manual step.

When two reports disagree about the same days, the newer one counts: the one that ends later or, if both end on the same day, the one NDEX printed last. An older report that you drop in again is left out, with a note. **Undo** removes the most recent import; the accounts it created stay.

**You can edit imported activities in Wealthfolio.** An edit that changes cash, units or the security makes Wealthfolio differ from NDEX, so the next import stops and names it. The same happens when you move an activity to another account. Take the change back, then import. If that is hard, delete the activity: the next import brings it back as NDEX has it. Your notes stay, except on what you delete. A note on a trade that NDEX cancels can be lost.

**Wealthfolio's Data Health page may show notes after an import.** "Incomplete cost basis" means [missing book costs](#book-costs-of-securities-that-were-transferred-in). "Negative balance" usually means that NDEX dated a purchase a day or a few days before the money for it arrived. "Price updates needed" also appears after a Canadian holiday, because Wealthfolio counts every weekday as a trading day. It goes away with the next prices.

**When NDEX closes an account, hide it in Wealthfolio instead of archiving it.** Open Settings, then Accounts, and choose **Hide** in the account's menu. The activity report marks it "(CLOSED)". An add-on cannot read an archived account, so part of your history would be missing. Returns then stop with a message until you restore the account, and so does an import that still lists it. The Retirement page goes on without it, and names it.

**Show a company's accounts apart.** NDEX does not say who owns an account, so everything outside a registered plan starts in the group "Non-registered". Open Settings, then Accounts, choose **Edit** in the account's menu and type the company's name under **Account group**. Later imports keep it. The Retirement page asks for the owner separately.

## Book costs of securities that were transferred in

NDEX's activity report often leaves out what a security had cost when it came from another broker, and the preview says how many are missing. Without that cost, Wealthfolio overstates your gains: a security you still hold shows too much profit, and one you have sold since counts everything the sale brought in as a realized gain. The dashboard and Holdings add that to the gain of any units you still hold. The gains per account, this add-on's returns and the Retirement page do not use book costs.

**The Realized and Unrealized Gain and Loss Reports settle most of them.** They show what the units you sold, or still hold, had cost, and the add-on works out the transfer's cost from that. It needs both of them, and an activity report that ends on the same day. Start that one and the realized gains on the day your accounts were opened. It fills in a cost only when NDEX's figures settle it and do not contradict each other, and keeps where it came from.

- **For a new import,** drop these two in with the others.
- **For transfers you already imported,** export all three again, the activity report and the realized gains with their end on **Current Date**, and drop them in together. An older activity report can lack a change that the other two already count. The import adds what is new, and replaces only the transfers that lack a cost.

Later imports keep the cost, also without these two. Still, add them every month: when NDEX corrects something that a cost was worked out from, only newer ones put it right.

**One correction needs you.** NDEX can correct a cost weeks after the units arrived, with rows of its own that name no transfer. The cost in Wealthfolio then stays as it was, and **Book cost** in the preview shows the difference. Ask your advisor which figure is right. If it is not the one in Wealthfolio, change it there as described below.

**If one stays missing, enter it yourself.** Under Activities, search for the security, open its **Transfer In** and enter the figure under **Cost Basis**. It is the cost of **one unit**: Wealthfolio multiplies it by the quantity. Later imports keep it.

These are NDEX's figures. Before you use them for taxes, make sure that NDEX received the original cost from your previous broker. Wealthfolio's cost can end up above NDEX's, because it adds reinvested distributions and NDEX leaves them out.

## Compare month-end values

Every update does this. To repeat it alone, choose **Compare with NDEX**. It needs the monthly return report or a position report, reads your data and changes nothing.

For each month, it values the holdings at that day's closing prices and shows the difference from NDEX. "Within the day's prices" means NDEX's figure falls between the values at the day's lowest and highest prices. A day without a price or rate uses the one before, up to a week old. After that, the month gets no total.

**Exchange rates.** The add-on uses the Bank of Canada's rates once you approve that host. Otherwise it uses Wealthfolio's, which can be a day off.

**Prices that disagree with your trades.** Price providers rescale old prices after a split or similar event. If it happened after you sold, your reports do not show it, and the old values come out wrong. The add-on names the security. Look up the exact date and ratio, then add a Split in Wealthfolio, in an account that held it.

## Performance

Open **NDEX Performance** from the add-ons menu. A monthly update fills it in, or choose **Calculate**. It reads your data and changes none of it.

- **The same money elsewhere** shows what you would have if every deposit, transfer and withdrawal had gone into another portfolio on the same day: VFV, XIC, XEQT, half XEQT and half XIC, gold (GLD), a 60/40 mix of stocks and bonds, or the "Boring TFSA" of eight Canadian stocks and two dividend funds (XDG and XEI). The Boring TFSA appears twice: with 10% in each holding, and risk-balanced, with less in the holdings that move most. You can change the mix of stocks and bonds and how often portfolios are rebalanced.
- **What is in each portfolio** lists the securities and shares of every comparison. You can add, copy, edit and delete portfolios of your own there, such as what you held with a previous advisor.
- **Checked against NDEX** puts NDEX's printed returns beside the calculated ones.
- **Money in, money out and fees** covers each year, with fees by kind.

Fix any prices the page flags first, because they affect your returns. The benchmarks are hypothetical, chosen in hindsight, and pay no commissions, advice fees or tax. The page lists its methods under **How these figures are calculated**; the reasons are in [Architecture](docs/architecture.md#how-returns-are-calculated).

## Retirement

Open **Retirement** from the add-ons menu. It shows who owns what, projects your plan to an age you choose, and tests it under worse conditions. It sends nothing online and changes no account.

It needs some facts that are in no report:

- **The owner of each account:** Personal, Spouse, Joint, OpCo or HoldCo. The add-on never guesses, because tax depends on it.
- **Your birth month, house and mortgage.** If Wealthfolio already holds the house and mortgage, the form offers to copy their values. To add them there, open Holdings, then **Assets**, choose **Add Asset** and **Property**, and tick **Create and link a mortgage**. For a fixed rate in Canada, open **More options** and set **Interest calculation** to **Compounded semiannually**.
- **Your QPP pension at 65,** from your Statement of Participation.
- **Your tax rates.** They start at example values, and the page lists the ones you have not changed.

Read the rest of the form too, because the page does not list everything that is still at its starting value: yearly savings, your spouse's pensions and, if you plan to sell the house, the selling costs and the price of your next home.

Corporate tax balances (CDA, GRIP, RDTOH) are kept as a dated record. No calculation uses them.

**This is not a tax calculation or financial advice.** Taxes are flat rates that you choose. What is left out is listed under **How these figures are calculated** and in [Architecture](docs/architecture.md#how-the-retirement-projection-works).

**Load from a file** fills in the form from a JSON file, so you can keep your figures outside Wealthfolio. Numbers go in quotes, and fields you leave out get their starting value. So load the file first and type the rest afterwards: loading replaces everything on the form except the account owners. After saving the plan, choose **Update prices and results** in NDEX Importer once more, so that the saved update includes it. `src/retirement/plan.ts` lists the fields. Keep the file in `private/`, which Git ignores.

```json
{ "birthMonth": "1975-04", "retirementAge": "60", "homeValue": "500000", "houseAsOf": "2026-06" }
```

## Ask an AI assistant

Two servers let an assistant such as Claude read your finances over MCP. Neither can change anything, as long as you give Wealthfolio's a **Read-only** token. Both are off until you set them up. **Whatever the assistant reads is sent to the company that runs it.**

| Server | Answers questions about |
| --- | --- |
| Wealthfolio's own | Accounts, holdings, activities, income, net worth |
| `ndex-mcp.mjs`, from this project | Returns checked against NDEX, fees, simulated benchmarks, the retirement plan and what-if questions |

### The add-on's analytics

After an update, choose **Save analytics file** and keep `ndex-analytics.json` in a folder of its own. Next time, save over it. The file holds totals, returns by period, month-end values, what each owner has by account type, and your retirement plan with birth months. It holds no account names or numbers, holdings or transactions.

`pnpm run package` also writes `dist/ndex-mcp.mjs`. It opens only that file or folder. To add it to Claude Code, use full paths:

```bash
claude mcp add ndex-analytics -- node /full/path/to/wealthfolio-ndex/dist/ndex-mcp.mjs /full/path/to/folder
```

This works in the folder where you run it. Add `--scope user` after `add` to use it in every folder. For another assistant, give it the same command: `node`, then the two paths.

The server reads the newest file for every question, and every answer says which date it is for.

It has four tools: `portfolio_summary`, `investment_returns`, `benchmark_comparison` and `retirement_projection`. The last one can try other assumptions, such as an earlier retirement, without saving them. Answers never include birth months.

### Wealthfolio's own server

In the Mac app:

1. Open Settings, then **AI agent access**, and switch it on.
2. Choose **Start**, and turn on **Start automatically with Wealthfolio**. Otherwise it is off again after every restart.
3. Choose **Create token**, enter a name and keep **Read-only**. Copy the token, which is shown only once. It ends after 90 days unless you choose another time.

Then connect Claude Code. Use the address the page shows, if it is a different one:

```bash
claude mcp add --transport http wealthfolio http://127.0.0.1:8639/mcp --header "Authorization: Bearer YOUR_TOKEN"
```

This too works in the folder where you run it, unless you add `--scope user` after `add`.

In Docker, set `WF_MCP_ENABLED=true`, which needs a password, and use your server's address with `/mcp`.

This server works only while Wealthfolio is open and unlocked. It shows account names and transaction texts. **Both can contain NDEX account numbers,** and renaming the accounts changes only the names.

## Commands

| Command | Purpose |
| --- | --- |
| `pnpm test` | All tests that can run on this computer |
| `pnpm run test:private` | Tests on real reports only; fails if they are missing |
| `pnpm reconcile <folder>` | Reconciles reports without Wealthfolio. Prints counts only, unless you add `--details` |
| `pnpm run build:mcp` | Builds only `dist/ndex-mcp.mjs` |
| `pnpm sample <folder>` | Writes PDFs for an invented household |
| `pnpm run type-check` | Type check |

### Test against a real Wealthfolio

Use an empty, throwaway server with CAD as its currency, built from the tag of the version you use. Wealthfolio's main branch is ahead of its releases but shows the same version number. The test imports, runs the monthly update, compares Wealthfolio's own holdings with the reports, repeats the import, and undoes it.

```bash
NDEX_LIVE_URL=http://127.0.0.1:8088 NDEX_LIVE_REPORTS=data/sample pnpm vitest run tests/live
```

For a server without internet access, add `NDEX_LIVE_US_MIC=XNYS`. The test then supplies an exchange rate and a US listing, which the server cannot look up.

To check every month-end and return as well, use real reports and add `NDEX_LIVE_PRICES=1`. The server then looks up your tickers online. The test asks the Bank of Canada for rates and Yahoo Finance for benchmark prices.

## Private data

- `private/`, `data/`, analytics files, Wealthfolio's databases, and every PDF, CSV and Excel file are ignored by Git.
- Tests use an invented household with securities you do not hold. Tests on real reports read `private/expected.json` and are skipped without it. One of them checks every file Git would take for account numbers, names, account labels, securities and amounts from your reports. **Run `pnpm run test:private` before each commit.**
- `src/normalization/securities.ts` names three ETFs, because the import needs to know that they trade on Cboe Canada.

`private/expected.json` holds the folder of your reports and the figures they must match. See `tests/reports/real-reports.test.ts` for the fields.

## More

- [Architecture, limits and plan](docs/architecture.md)
- [NDEX activity codes](docs/transaction-codes.md)
