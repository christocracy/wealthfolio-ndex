<p align="center">
  <a href="https://www.transistorsoft.com"><img src="docs/images/transistor-software.png" width="110" alt="Transistor Software"></a>
</p>

<h1 align="center">NDEX Importer</h1>

<p align="center"><strong>Your NDEX portfolio, in an app you'll enjoy opening.</strong><br>
A <a href="https://wealthfolio.app">Wealthfolio</a> add-on by <a href="https://www.transistorsoft.com">Transistor Software</a></p>

<p align="center"><a href="#1-install-wealthfolio">Install</a> · <a href="#3-get-your-reports-from-ndex">First import</a> · <a href="#is-it-safe">Is it safe?</a> · <a href="#questions">Questions</a></p>

---

Does your investment advisor give you access to the NDEX website? Then you have probably seen your portfolio as long PDF reports.

**NDEX Importer reads those PDFs and puts everything into Wealthfolio,** a modern portfolio app that runs on your own computer: every account, purchase, dividend and fee, back to the first day.

> **This is a test version.** So far it has been tested with the reports of one household. Yours may contain something it has not seen before. If so, it stops and says so. It does not guess.

<p align="center"><img src="docs/images/wealthfolio-dashboard.png" alt="Wealthfolio's dashboard: the value of all accounts over time, with the accounts and holdings below it"></p>

<p align="center"><sub>An invented portfolio, imported from invented NDEX reports with this add-on. So are all the others on this page.</sub></p>

## What you get

- **Your whole history, in one go.** Accounts, trades, dividends, fees and transfers, with no typing.
- **Checked to the cent.** Before anything is imported, the add-on rebuilds your cash and units from the transactions and compares them with NDEX's own figures. If they disagree, you can't import.
- **What you really pay.** Management fees, custody fees and sales tax, year by year, and what they took off your return.
- **Your returns, checked.** Calculated again and shown beside the ones NDEX reports.
- **A few minutes a month.** Drop in the new reports. What is already there is recognized and not added twice.
- **An Undo button,** if you change your mind about an import.

<p align="center"><img src="docs/images/returns-and-fees.png" alt="The fees of each year: management fees, custody fees, withdrawal fees, GST and QST, and the total"></p>

## Meet Wealthfolio

[Wealthfolio](https://wealthfolio.app) is the app that shows it all. It is free and open source, you don't need an account, and your data stays in a file on your computer.

It shows what you own and how it has grown, across all your accounts. You can add your other investments, your house and your mortgage, and see your whole net worth in one place.

<p align="center"><img src="docs/images/wealthfolio-holdings.png" alt="Wealthfolio's list of holdings, with the quantity, price, value and return of each"></p>

Wealthfolio is made by Teymz Inc., not by us. It also sells an optional subscription called Wealthfolio Connect. **You don't need it for this add-on.**

---

# Get started

Plan about half an hour the first time. You need a Mac or a Windows computer, and your sign-in for the NDEX website.

## 1. Install Wealthfolio

Go to **[wealthfolio.app/download](https://wealthfolio.app/download)** on the computer you want to use. The iPhone, iPad and Android apps can't do this part.

<details open>
<summary><strong>On a Mac</strong> (macOS 12 or later)</summary>

1. Find out which Mac you have: open the **Apple menu** in the top left corner and choose **About This Mac**. If it says **Chip: Apple**, you need the **Apple silicon** version. If it says **Processor: Intel**, you need the **Intel** version.
2. Download that version and open the file.
3. Drag Wealthfolio into your **Applications** folder, then open it from there.

Install the latest macOS and Safari updates first. Wealthfolio uses Safari's engine, and reading PDFs needs Safari 17.4 or later.
</details>

<details open>
<summary><strong>On Windows</strong> (Windows 10 or later)</summary>

1. Download the Windows version. Almost every PC needs **x64**. Only PCs with a Snapdragon or other ARM processor need **ARM64**.
2. Open the file and follow the steps.
3. If Windows says **"Windows protected your PC"**, choose **More info** and check that the publisher is **Teymz Inc.** Only then choose **Run anyway**. If it shows another name, stop and download it again from the address above.

We have tested this add-on on a Mac, but not on Windows yet. Tell us how it goes.
</details>

**The first time you open Wealthfolio,** it shows four short pages:

1. **Two ways to track your portfolio.** There is nothing to choose here. Choose **Continue**.
2. **Preferences.** Choose **Canada** and **CAD**, then **Continue**.
3. **Theme.** Pick the look you like, then **Continue**.
4. **Wealthfolio Connect.** This is the optional subscription. Choose **Get Started** to go on without it.

<p align="center"><img src="docs/images/wealthfolio-first-start.png" width="640" alt="The preferences page: 1, choose Canada. 2, choose CAD. 3, choose Continue"></p>

If it offers an update later, choose **Remind me later** until we have tested the add-on with it. We tested with Wealthfolio 3.14.1.

## 2. Add NDEX Importer

**[Download NDEX Importer](https://github.com/christocracy/wealthfolio-ndex/releases/latest/download/ndex-importer.zip)**

You get one file, `ndex-importer.zip`, always in the newest version. **Don't open or unzip it.**

1. In Wealthfolio, open **Settings**, the gear at the bottom left.
2. Choose **Add-ons**, near the end of the list. You may have to scroll down.
3. Choose **Install from file**, and pick the ZIP file. If you already have an add-on, this button is a **+** instead.

<p align="center"><img src="docs/images/addon-install-file.png" alt="Wealthfolio's settings: 1, the gear. 2, Add-ons. 3, Install from file"></p>

Wealthfolio now lists everything the add-on may do. Take a moment to read it, then scroll to the end:

1. Under **Network hosts** there is one website: `www.bankofcanada.ca`, for exchange rates. Tick it.
2. Choose **Approve & install**.

<p align="center"><img src="docs/images/addon-install-approve.png" width="640" alt="The end of the list of permissions: 1, tick www.bankofcanada.ca. 2, choose Approve and install"></p>

Wealthfolio warns that the add-on has **extensive access to sensitive financial data**. That is true: it writes your accounts and transactions, so it has to be able to read them. [Here is why you can still trust it](#is-it-safe), and how to check.

<details>
<summary>On a Mac, the ZIP file turned into a folder?</summary>

Safari can unzip downloads by itself. In Safari, open **Settings**, then **General**, switch off **Open "safe" files after downloading**, and download the file again.
</details>

## 3. Get your reports from NDEX

Sign in to the NDEX website as you always do, and choose **Reports** in the menu on the left. The report form opens in a window of its own.

<p align="center"><img src="docs/images/ndex-menu.png" width="204" alt="NDEX's menu, with Reports marked under Household-based Options"></p>

NDEX can't create a long Activity Report together with the others, so **fill in the form twice and save two PDFs, both on the same day.** Leave every setting that isn't mentioned here as it is.

### The first PDF: your activities

<p align="center"><img src="docs/images/ndex-first-pdf.png" width="700" alt="The top of the report form, with the six settings for the first PDF numbered from top to bottom"></p>

1. **The three boxes at the top:** the first one **off**, the other two **on**. With shortened account numbers, the import can't work.
2. **Activity Report:** tick it, and no other report.
3. **Currency:** Account Currency.
4. **Search by:** Process Date.
5. **Period Start:** type the day your accounts were opened, such as 2020/01/15. Use the same day every time.
6. **Period End:** Current Date.

Then scroll to the end of the form and choose **Create**, at the bottom right. If you don't see it, scroll to the right or make the window wider. A long history can take a few minutes. Save the PDF.

<p align="center"><img src="docs/images/ndex-create.png" width="400" alt="The Create button, at the bottom right of the form"></p>

### The second PDF: holdings, gains and returns

Go back to the form and **untick Activity Report**. Check that the three boxes at the top are still as in the first picture. Then tick these four reports:

<p align="center"><img src="docs/images/ndex-second-pdf-position.png" width="720" alt="1, the Position Report"></p>

1. **Position Report:** tick it. Its date stays on Current Date.

<p align="center"><img src="docs/images/ndex-second-pdf-gains.png" width="720" alt="2, the Realized Gain and Loss Report. 3, its start. 4, its end. 5, the Unrealized Gain and Loss Report"></p>

2. **Realized Gain and Loss Report:** tick it.
3. **Period Start:** the same day as in the first PDF.
4. **Period End:** Current Date.
5. **Unrealized Gain and Loss Report:** tick it.

<p align="center"><img src="docs/images/ndex-second-pdf-returns.png" width="720" alt="6, the Monthly Rate of Return Report. 7, its start. 8, its end. 9, Monthly"></p>

6. **Monthly Rate of Return (ROR):** tick it. It's near the end of the form. Don't confuse it with **Rate of Return (ROR)**, which comes before it.
7. **Period Start:** the month your accounts were opened, such as 2020/01.
8. **Period End:** choose last month from the list.
9. **Display:** tick **Monthly**.

The position and return reports must be in Canadian dollars. If **Default Currency** gives you another one, choose Canadian dollars in their **Currency** lists.

Choose **Create** again, and save the second PDF.

## 4. Import them

**Open the add-on.** Choose **Add-ons** in Wealthfolio's sidebar (1), then **NDEX Importer** (2). The pin beside it gives it a place of its own in the sidebar.

<p align="center"><img src="docs/images/addon-open.png" width="480" alt="Wealthfolio's sidebar: 1, Add-ons. 2, NDEX Importer"></p>

**Drop in both PDFs together,** or choose **Choose files** and select both.

<p align="center"><img src="docs/images/import-drop.png" alt="The NDEX Importer page, with the box for the PDF reports at the top"></p>

**Read the preview.** Nothing has been saved yet. Under **Reconciliation** you see the checks against NDEX's figures. Each one should be green:

<p align="center"><img src="docs/images/import-checks.png" alt="The checks, each with a green label such as 3 of 3 exact"></p>

Below it, **What will change** shows which accounts and activities you are about to add. If all is well, choose **Import**:

<p align="center"><img src="docs/images/import-button.png" alt="What will change: the three accounts that will be created, and the Import button below them"></p>

Then leave Wealthfolio open and online for a few minutes, while it looks up prices. After that, open the **Dashboard**.

**Then make a backup:** open **Settings**, then **Backup & export**, and choose **Back up now**. Wealthfolio doesn't make one by itself. If you already used Wealthfolio before, make one before the import too.

Welcome to your portfolio. Next month, repeat steps 3 and 4.

---

# Is it safe?

You should ask that about anything that touches your finances. You don't have to take our word for it: below, you can check it yourself.

| What protects you | How |
|---|---|
| **Your reports stay with you** | The PDFs are read on your own computer. They are not uploaded, to us or to anyone else. |
| **We receive nothing** | There is no account, no tracking and no server of ours. |
| **It never asks for a password** | You sign in to NDEX yourself, in your own browser. The add-on has no connection to NDEX or to your advisor. |
| **It can't touch your money** | It only works inside Wealthfolio, which is a record of your portfolio. It can't trade or move anything. |
| **It is fenced in** | Wealthfolio runs every add-on in a sealed-off space without an internet connection of its own. An add-on can only ask Wealthfolio to contact the websites that you approved. |

## Check it yourself

**1. Read the list before you install.** Wealthfolio shows each permission and every website an add-on wants to contact. For this one, there should be exactly one: `www.bankofcanada.ca`. It receives the range of dates that your reports cover and, like every website, your internet address. It gets no names, account numbers, securities or amounts. To see the list again, open **Settings**, then **Add-ons**, point at NDEX Importer and choose the eye icon that appears.

**2. Pull the plug.** This is the clearest test, and anyone can do it:

1. Turn off Wi-Fi, and unplug the network cable if you have one.
2. Drop your PDFs into NDEX Importer.
3. The full preview appears, with all the checks. So your reports were read on your computer, because there was no way out.

Turn Wi-Fi on again before you import, because Wealthfolio then looks up your securities and prices.

**3. Say no to the Bank of Canada.** Leave its box empty, and the add-on can't contact any website at all, now or later. It then uses Wealthfolio's exchange rates, which can be a day off.

**4. Try it with an empty Wealthfolio first.** If you have only just installed it, there is nothing in it to lose.

**5. Ask someone technical.** The protection comes from Wealthfolio, not from us, and its source code is public. So is ours, on this page, and GitHub builds the ZIP file from it. They can look at [the page every add-on runs in](https://github.com/wealthfolio/wealthfolio/blob/v3.14.1/apps/frontend/addon-sandbox.html) and see that it allows no connections at all (`connect-src 'none'`). The permissions and the one website are in `manifest.json`, inside the ZIP file.

## Ask an AI to check it

If you use ChatGPT, Claude, Gemini or another AI assistant, it can look through the add-on for you:

1. [Download the ZIP file](#2-add-ndex-importer), if you haven't yet. It holds only the add-on, and nothing about you.
2. Start a new chat and attach `ndex-importer.zip`.
3. Copy this text, paste it into the chat and send it:

```text
I'm thinking of installing the attached add-on, ndex-importer.zip, in Wealthfolio,
a portfolio app that holds my financial data. I'm not a programmer. Please check
whether it is safe. Don't rely on its README or on anything its author says: look
at manifest.json and at the code in dist/addon.js.

Answer these questions, and show me the lines that support each answer:

1. Which permissions does it ask for, and does it need each one for what it does?
2. Which websites can it contact, and what exactly does it send them? Can my
   reports, names, account numbers or amounts leave my computer?
3. Does it ask for, read or store passwords or keys?
4. What can it add, change or delete in Wealthfolio?
5. Is there anything hidden or suspicious, such as disguised code, tracking, or
   code that it downloads and runs?

The file also contains open-source libraries. Keep those apart from the add-on's
own code. The readable source code is at
https://github.com/christocracy/wealthfolio-ndex if you can open it.

Finish with your verdict in plain words, the biggest risks, and everything you
could not check. If you can't open the ZIP or read all of the code, say so
instead of guessing.
```

**Attach only this ZIP file.** Never give the AI your reports or a Wealthfolio backup: those do hold your finances.

An AI can miss things or be wrong, so take its answer as a second opinion, not as proof. It also counts only for the version you attached. Ask it to explain anything that worries you, or [ask us](https://github.com/christocracy/wealthfolio-ndex/issues).

## What does go online

To be complete: **Wealthfolio itself** looks up prices, so it sends the ticker symbols of your investments to its price providers, but not the amounts. It also checks for updates, for itself and for your add-ons.

If you choose to connect an AI assistant to Wealthfolio, that assistant sends what it reads to the company that runs it. This is off unless you set it up.

## What you can do

- Get the ZIP file only from the link on this page.
- Back up after each import, and keep the backup somewhere safe. It holds your financial history.
- Lock your computer with a password. Anyone who can open Wealthfolio can see what you own.

---

# Questions

<details>
<summary><strong>It says "This cannot be imported yet"</strong></summary>

The reason is written below it. Usually a setting in step 3 was different, for example shortened account numbers or a start date that is too late. Nothing has been saved, so correct it, create the reports again and drop them in.

If it says that an activity code is not known, your reports contain a kind of transaction the add-on has not seen before. [Tell us the code](https://github.com/christocracy/wealthfolio-ndex/issues), and nothing else from your reports.
</details>

<details>
<summary><strong>What is the Retirement page?</strong></summary>

An early draft, built for a household in Quebec. It uses the Quebec Pension Plan (QPP), not the CPP. If you live elsewhere, ignore its results.
</details>

<details>
<summary><strong>How do I install a new version?</strong></summary>

[Download it again](#2-add-ndex-importer), and install the new ZIP over the old one, in the same way. Tick `www.bankofcanada.ca` again. **Don't remove the old version first.** That deletes its import history, and earlier imports can no longer be undone.

[All versions](https://github.com/christocracy/wealthfolio-ndex/releases) are listed with their dates.
</details>

<details>
<summary><strong>How do I take it all out again?</strong></summary>

Choose **Undo** in NDEX Importer first, for each import, starting with the newest. Then remove the add-on in Settings, then Add-ons. The empty accounts stay, and you can delete those in Settings, then Accounts.
</details>

<details>
<summary><strong>Can I use the numbers for my taxes?</strong></summary>

No. Use the tax slips and reports from your advisor's firm.
</details>

<details>
<summary><strong>Where can I ask a question?</strong></summary>

[On GitHub, under Issues](https://github.com/christocracy/wealthfolio-ndex/issues). You need a free GitHub account. **Everyone can read what you write there.** Never add your reports, screenshots of your portfolio, account numbers, names or amounts.
</details>

<details>
<summary><strong>Where are all the details?</strong></summary>

In the [full guide](docs/guide.md): book costs, closed accounts, company accounts, AI assistants, and everything for developers. The methods are explained in [Architecture](docs/architecture.md), and the transaction codes in [NDEX activity codes](docs/transaction-codes.md).
</details>

---

<p align="center">
  <img src="docs/images/transistor-software.png" width="40" alt=""><br>
  Made by <a href="https://www.transistorsoft.com">Transistor Software</a>
</p>

<sub>A test version, provided as is and without any guarantee. It is not financial, investment or tax advice. Always compare important figures with the statements from your advisor's firm. NDEX Importer is an independent project. It is not affiliated with, or endorsed by, NDEX Systems or Teymz Inc. Wealthfolio is a trademark of Teymz Inc. NDEX is named only to say which reports this add-on reads. © 2027 Transistor Software. The code has the <a href="LICENSE">MIT license</a>, which does not cover the Transistor Software name and logo. The add-on contains <a href="THIRD-PARTY-LICENSES.txt">libraries by others</a>.</sub>
