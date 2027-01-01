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

## What you get

- **Your whole history, in one go.** Accounts, trades, dividends, fees and transfers, with no typing.
- **Checked to the cent.** Before anything is imported, the add-on rebuilds your cash and units from the transactions and compares them with NDEX's own figures. If they disagree, you can't import.
- **What you really pay.** Management fees, custody fees and sales tax, year by year, and what they took off your return.
- **Your returns, checked.** Calculated again and shown beside the ones NDEX reports.
- **A few minutes a month.** Drop in the new reports. What is already there is recognized and not added twice.
- **An Undo button,** if you change your mind about an import.

## Meet Wealthfolio

[Wealthfolio](https://wealthfolio.app) is the app that shows it all. It is free and open source, you don't need an account, and your data stays in a file on your computer.

It shows what you own and how it has grown, across all your accounts. You can add your other investments, your house and your mortgage, and see your whole net worth in one place.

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

**The first time you open Wealthfolio,** choose **Canada** as your region, then check that the currency is **CAD**.

If it offers an update later, choose **Remind me later** until we have tested the add-on with it. We tested with Wealthfolio 3.14.1.

## 2. Add NDEX Importer

You received the add-on as one file, named `ndex-importer-` with a version number and `.zip`. **Don't open or unzip it.**

1. In Wealthfolio, open **Settings**, then **Add-ons**.
2. Choose **Install from file**, and pick the ZIP file.
3. Wealthfolio now lists everything the add-on may do. Take a moment to read it.
4. Under **Network hosts** there is one website: `www.bankofcanada.ca`, for exchange rates. Tick it.
5. Choose **Approve & install**.

Wealthfolio warns that the add-on has **extensive access to sensitive financial data**. That is true: it writes your accounts and transactions, so it has to be able to read them. [Here is why you can still trust it](#is-it-safe), and how to check.

<details>
<summary>On a Mac, the ZIP file turned into a folder?</summary>

Safari can unzip downloads by itself. In Safari, open **Settings**, then **General**, switch off **Open "safe" files after downloading**, and download the file again.
</details>

## 3. Get your reports from NDEX

Sign in to the NDEX website as you always do, and open **Reports**. NDEX can't create a long Activity Report together with the others, so **do this twice and save two PDFs:**

| | Tick these reports |
|---|---|
| **First PDF** | Activity Report |
| **Second PDF** | Position Report, Realized Gain and Loss Report, Unrealized Gain and Loss Report, Monthly Rate of Return (ROR) |

Use these settings both times:

| Setting | Choose |
|---|---|
| **Display confidential client/account Ids** | **Off.** With shortened account numbers, the import can't work |
| **Display closed accounts** | On |
| **Display accounts with zero (0) balances** | On |
| **Activity Report** | Account Currency, and Process Date |
| **Start date** | The day your accounts were opened, and for the Monthly Rate of Return that month. Use the same ones every time |
| **End date** | Current Date. For the Monthly Rate of Return: last month |
| **Monthly Rate of Return** | Tick **Monthly** |
| **Position and return reports** | In Canadian dollars |

Then choose **Create** at the bottom of the page. A long history can take a few minutes.

## 4. Import them

1. Open **NDEX Importer** in Wealthfolio's sidebar.
2. Drop in both PDFs **together**.
3. Read the preview. It shows the reports it found, the checks against NDEX's figures, and what will change. Nothing has been saved yet.
4. If all is well, import. Then leave Wealthfolio open and online for a few minutes, while it looks up prices.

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

**1. Read the list before you install.** Wealthfolio shows each permission and every website an add-on wants to contact. For this one, there should be exactly one: `www.bankofcanada.ca`. It receives a range of dates, and nothing about you. To see the list again, open **Settings**, then **Add-ons**, and choose the eye icon on NDEX Importer.

**2. Pull the plug.** This is the clearest test, and anyone can do it:

1. Turn off Wi-Fi, and unplug the network cable if you have one.
2. Drop your PDFs into NDEX Importer.
3. The full preview appears, with all the checks. So your reports were read on your computer, because there was no way out.

Turn Wi-Fi on again before you import, because Wealthfolio then looks up your securities and prices.

**3. Say no to the Bank of Canada.** Leave its box empty, and the add-on can't contact any website at all, now or later. It then uses Wealthfolio's exchange rates, which can be a day off.

**4. Try it with an empty Wealthfolio first.** If you have only just installed it, there is nothing in it to lose.

**5. Ask someone technical.** The protection comes from Wealthfolio, not from us, and its source code is public. They can look at [the page every add-on runs in](https://github.com/wealthfolio/wealthfolio/blob/v3.14.1/apps/frontend/addon-sandbox.html) and see that it allows no connections at all (`connect-src 'none'`). The permissions and the one website are in `manifest.json`, inside the ZIP file.

## What does go online

To be complete: **Wealthfolio itself** looks up prices, so it sends the ticker symbols of your investments to its price providers, but not the amounts. It also checks for updates, for itself and for your add-ons.

If you choose to connect an AI assistant to Wealthfolio, that assistant sends what it reads to the company that runs it. This is off unless you set it up.

## What you can do

- Get the ZIP file only from us, or from someone you trust who got it from us.
- Back up after each import, and keep the backup somewhere safe. It holds your financial history.
- Lock your computer with a password. Anyone who can open Wealthfolio can see what you own.

---

# Questions

<details>
<summary><strong>It says "This cannot be imported yet"</strong></summary>

The reason is written below it. Usually a setting in step 3 was different, for example shortened account numbers or a start date that is too late. Nothing has been saved, so correct it, create the reports again and drop them in.

If it says that an activity code is not known, your reports contain a kind of transaction the add-on has not seen before. Tell us the code. **Please don't send us your reports.**
</details>

<details>
<summary><strong>What is the Retirement page?</strong></summary>

An early draft, built for a household in Quebec. It uses the Quebec Pension Plan (QPP), not the CPP. If you live elsewhere, ignore its results.
</details>

<details>
<summary><strong>How do I install a new version?</strong></summary>

Install the new ZIP over the old one, in the same way, and tick `www.bankofcanada.ca` again. **Don't remove the old version first.** That deletes its import history, and earlier imports can no longer be undone.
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
<summary><strong>Where are all the details?</strong></summary>

In the [full guide](docs/guide.md): book costs, closed accounts, company accounts, AI assistants, and everything for developers. The methods are explained in [Architecture](docs/architecture.md), and the transaction codes in [NDEX activity codes](docs/transaction-codes.md).
</details>

---

<p align="center">
  <img src="docs/images/transistor-software.png" width="40" alt=""><br>
  Made by <a href="https://www.transistorsoft.com">Transistor Software</a>
</p>

<sub>A test version, provided as is and without any guarantee. It is not financial, investment or tax advice. Always compare important figures with the statements from your advisor's firm. NDEX Importer is an independent project. It is not affiliated with, or endorsed by, NDEX Systems or Teymz Inc. Wealthfolio is a trademark of Teymz Inc. NDEX is named only to say which reports this add-on reads. © 2027 Transistor Software.</sub>
