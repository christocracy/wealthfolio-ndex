# NDEX Importer for Wealthfolio

Imports PDF reports from NDEX Systems (f-engine) into [Wealthfolio](https://wealthfolio.app) each month, checks them against the balances NDEX prints, rebuilds month-end values from market prices, calculates your returns, compares your portfolio with simulated benchmarks, and projects your retirement. Imports can be undone. An AI assistant can read the results, if you set that up.

It reads the Client Activity Report, the Household Monthly Rate of Return Report, the position report, and the return summary page attached to them. The PDFs are read inside the add-on and never leave your computer.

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
3. Pick `dist/ndex-importer-0.5.1.zip`, tick both boxes under **Network hosts**, and choose **Approve & install**. Wealthfolio warns about extensive access, because the add-on reads and writes your accounts.

To update, install the new zip over the old version. **Do not remove the add-on first.** That deletes its import history, so earlier imports can no longer be undone, and your retirement plan.

To run Wealthfolio in Docker, follow its own `compose.yml`, which requires a secret key and a password. Bind it to `127.0.0.1` to keep it on your computer.

## Every month

1. Open **NDEX Importer**. It lists the reports to export from NDEX, with their exact dates, and shows when a month is ready. **The first time,** export the Client Activity Report from the day your accounts were opened, so that every balance starts at zero.
2. Export them as PDF, in Canadian dollars, and drop them in together.
3. Read the preview. The import stays disabled until everything reconciles.
4. Import. The add-on reads everything back and compares it with NDEX again.

The rest runs by itself. It refreshes prices, compares month-ends with NDEX, recalculates returns and benchmarks, and updates the retirement plan. You see what changed since the last update, split into money added and gains. Each step shows whether it finished or needs a look. A step that fails does not undo the import: fix the cause, then update again.

Back up Wealthfolio before the first import, and keep its window open until the results appear. **After the first import, leave it open and online for a few more minutes.** It then looks up each security's asset class, sector and region, and does that only once. If it is interrupted, choose **Add classifications** on the security's page.

If an import is cut off, drop the same reports in again to finish it, or undo it. An undo that is cut off can be repeated.

**If your Wealthfolio profile has a password,** it locks after five minutes without a click or key press outside the add-on's page, and whenever the Mac sleeps, its screen is locked or another user is switched to. That stops an import or update, and you lose changes on the Retirement page that you have not saved. During long work, click Wealthfolio's sidebar now and then.

**Past updates** keeps the main figures of the last update for each day your figures reached, as they were at the time.

NDEX has no way to send reports by itself, so exporting them stays a manual step.

Later reports may overlap earlier ones, but must not leave a gap. The add-on refuses one that does. When two reports disagree about the same days, the one NDEX printed last counts. An older report that you drop in again is left out, with a note. **Undo** removes the most recent import; the accounts it created stay.

**You can edit imported activities in Wealthfolio.** An edit that changes cash, units or the security makes Wealthfolio differ from NDEX, so the next import stops and names it. The same happens when you move an activity to another account. Take the change back, then import. Your notes stay.

**When NDEX closes an account, hide it in Wealthfolio instead of archiving it.** An add-on cannot read an archived account, so part of your history would be missing. Returns then stop with a message until you restore the account, and so does an import that still lists it. The Retirement page goes on without it, and names it.

## Compare month-end values

Every update does this. To repeat it alone, choose **Compare with NDEX**. It needs the monthly return report or a position report, reads your data and changes nothing.

For each month, it values the holdings at that day's closing prices and shows the difference from NDEX. "Within the day's prices" means NDEX's figure falls between the values at the day's lowest and highest prices. A day without a price or rate uses the one before, up to a week old. After that, the month gets no total.

**Exchange rates.** The add-on uses the Bank of Canada's rates once you approve that host. Otherwise it uses Wealthfolio's, which can be a day off.

**Prices that disagree with your trades.** Price providers rescale old prices after a split or similar event. If it happened after you sold, your reports do not show it, and the old values come out wrong. The add-on names the security. Look up the exact date and ratio, then add a Split in Wealthfolio, in an account that held it.

## Performance

Open **NDEX Performance** from the add-ons menu. A monthly update fills it in, or choose **Calculate**. It reads your data and changes none of it.

- **The same money elsewhere** shows what you would have if every deposit, transfer and withdrawal had gone into another portfolio on the same day: VFV, XIC, XEQT, gold (GLD), a 60/40 mix, or the "Boring TFSA" of eight Canadian stocks and two dividend funds (XDG and XEI). You can change the mix and how often portfolios are rebalanced.
- **Checked against NDEX** puts NDEX's printed returns beside the calculated ones.
- **Money in, money out and fees** covers each year, with fees by kind.

Fix any prices the page flags first, because they affect your returns. The benchmarks are hypothetical, chosen in hindsight, and pay no commissions, advice fees or tax. The page lists its methods under **How these figures are calculated**; the reasons are in [Architecture](docs/architecture.md#how-returns-are-calculated).

## Retirement

Open **Retirement** from the add-ons menu. It shows who owns what, projects your plan to an age you choose, and tests it under worse conditions. It sends nothing online and changes no account.

It needs some facts that are in no report:

- **The owner of each account:** Personal, Spouse, Joint, OpCo or HoldCo. The add-on never guesses, because tax depends on it.
- **Your birth month, house and mortgage.** If Wealthfolio already holds the house and mortgage, the form offers to copy their values.
- **Your QPP pension at 65,** from your Statement of Participation.
- **Your tax rates.** They start at example values. The page lists every assumption that is still an example.

Corporate tax balances (CDA, GRIP, RDTOH) are kept as a dated record. No calculation uses them.

**This is not a tax calculation or financial advice.** Taxes are flat rates that you choose. What is left out is listed under **How these figures are calculated** and in [Architecture](docs/architecture.md#how-the-retirement-projection-works).

**Load from a file** fills in the form from a JSON file, so you can keep your figures outside Wealthfolio. Numbers go in quotes, and fields you leave out get their starting value. `src/retirement/plan.ts` lists the fields. Keep the file in `private/`, which Git ignores.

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

Use an empty, throwaway server, built from the tag of the version you use. Wealthfolio's main branch is ahead of its releases but shows the same version number. The test imports, runs the monthly update, compares Wealthfolio's own holdings with the reports, repeats the import, and undoes it.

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
