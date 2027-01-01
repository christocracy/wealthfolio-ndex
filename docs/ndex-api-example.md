# Example: a read-only API for client data

This is a suggestion, written from a client's side. We don't know of such an API at NDEX today. All names, accounts and figures are invented.

**The goal:** clients can use their own portfolio data in the app of their choice. NDEX supplies correct data, and doesn't have to build every screen.

**The scope:** six requests that only read. No trading, no money movement, and no changes to accounts or client details.

| Request | What it returns |
|---|---|
| `GET /v1/accounts` | The accounts that the client may see, including closed ones |
| `GET /v1/accounts/{id}/transactions` | Every transaction in a period, with the opening and closing cash |
| `GET /v1/accounts/{id}/holdings` | Units, book value, market value and cash on one day |
| `GET /v1/accounts/{id}/returns` | Monthly values, flows and returns |
| `GET /v1/documents` | A list of statements and tax slips |
| `GET /v1/documents/{id}/content` | One document, as PDF |

## Signing in

OAuth 2.0, authorization code flow with PKCE:

1. The app sends the client to NDEX's own sign-in page. The app never sees the password.
2. NDEX shows what the app asks for, and the client agrees or refuses.
3. The app gets an access token for a short time, such as 15 minutes, and a refresh token that changes with each use.
4. The client can see the connected apps in NDEX and disconnect any of them at once.

| Scope | Gives access to |
|---|---|
| `accounts:read` | Accounts, with shortened account numbers |
| `accounts.numbers:read` | Full account numbers |
| `transactions:read` | Transactions |
| `holdings:read` | Holdings and cash |
| `returns:read` | Monthly returns |
| `documents:read` | Statements and tax slips |

**Clients should be able to register a personal app for their own accounts.** If only approved companies get access, a client who wants nothing more than their own data is left out.

## Accounts

`GET /v1/accounts`

```json
{
  "accounts": [
    {
      "id": "acc_01",
      "number": "•••••4567",
      "name": "Alex Example, TFSA",
      "holder": { "id": "cli_01", "name": "Alex Example" },
      "type": "TFSA",
      "currency": "CAD",
      "status": "open",
      "openedOn": "2028-03-01",
      "closedOn": null,
      "dataThrough": "2030-01-31"
    }
  ]
}
```

- `id` never changes, even when the account number does.
- `dataThrough` is the last day that NDEX has fully processed.

## Transactions

`GET /v1/accounts/acc_01/transactions?from=2030-01-01&to=2030-01-31`

```json
{
  "accountId": "acc_01",
  "from": "2030-01-01",
  "to": "2030-01-31",
  "cash": [{ "currency": "CAD", "opening": "1250.00", "closing": "316.66" }],
  "transactions": [
    {
      "id": "txn_1001",
      "status": "posted",
      "type": "distribution",
      "code": "TXPDDV",
      "description": "EXAMPLE CANADIAN EQUITY ETF",
      "tradeDate": "2030-01-07",
      "settlementDate": "2030-01-07",
      "security": { "symbol": "XMPL", "exchange": "XTSE", "isin": null, "name": "Example Canadian Equity ETF" },
      "quantity": null,
      "price": null,
      "commission": null,
      "amount": "38.40",
      "currency": "CAD",
      "bookValue": null,
      "gain": null,
      "relatedId": null,
      "updatedAt": "2030-01-08T02:10:00Z"
    },
    {
      "id": "txn_1002",
      "status": "posted",
      "type": "buy",
      "code": "BUY",
      "description": "EXAMPLE CANADIAN EQUITY ETF",
      "tradeDate": "2030-01-14",
      "settlementDate": "2030-01-15",
      "security": { "symbol": "XMPL", "exchange": "XTSE", "isin": null, "name": "Example Canadian Equity ETF" },
      "quantity": "20",
      "price": "45.10",
      "commission": "9.95",
      "amount": "-911.95",
      "currency": "CAD",
      "bookValue": null,
      "gain": null,
      "relatedId": null,
      "updatedAt": "2030-01-15T02:10:00Z"
    },
    {
      "id": "txn_1003",
      "status": "posted",
      "type": "fee",
      "code": "E70",
      "description": "MANAGEMENT FEE",
      "tradeDate": "2030-01-31",
      "settlementDate": "2030-01-31",
      "security": null,
      "quantity": null,
      "price": null,
      "commission": null,
      "amount": "-52.00",
      "currency": "CAD",
      "bookValue": null,
      "gain": null,
      "relatedId": null,
      "updatedAt": "2030-02-01T02:10:00Z"
    },
    {
      "id": "txn_1004",
      "status": "posted",
      "type": "tax",
      "code": "GS4",
      "description": "GST ON MANAGEMENT FEE",
      "tradeDate": "2030-01-31",
      "settlementDate": "2030-01-31",
      "security": null,
      "quantity": null,
      "price": null,
      "commission": null,
      "amount": "-2.60",
      "currency": "CAD",
      "bookValue": null,
      "gain": null,
      "relatedId": "txn_1003",
      "updatedAt": "2030-02-01T02:10:00Z"
    },
    {
      "id": "txn_1005",
      "status": "posted",
      "type": "tax",
      "code": "QS4",
      "description": "QST ON MANAGEMENT FEE",
      "tradeDate": "2030-01-31",
      "settlementDate": "2030-01-31",
      "security": null,
      "quantity": null,
      "price": null,
      "commission": null,
      "amount": "-5.19",
      "currency": "CAD",
      "bookValue": null,
      "gain": null,
      "relatedId": "txn_1003",
      "updatedAt": "2030-02-01T02:10:00Z"
    }
  ],
  "nextCursor": null
}
```

- **The period can start on the day the account was opened.** A long history comes in pages: send `nextCursor` back as `cursor`.
- **Opening cash plus every amount equals closing cash.** This one rule lets an app prove that nothing is missing. `from` and `to` therefore go by the date on which NDEX books the cash, and `cash` covers the whole period on every page.
- **Signs follow the account:** money or units coming in are positive, going out negative.
- **`code` is NDEX's own code.** `type` is the same thing in plain words, from a published list.
- **`bookValue` and `gain`** are filled in for sales.
- **`relatedId`** links what belongs together: a fee and its tax, a dividend and its withholding tax, or the two sides of a transfer or currency conversion.
- **Corrections stay visible.** A cancelled transaction keeps its `id` and gets the status `cancelled`, and no longer counts toward the cash. `?updatedSince=` returns everything that has changed since then, cancelled ones included.

## Holdings

`GET /v1/accounts/acc_01/holdings?date=2030-01-31`

```json
{
  "accountId": "acc_01",
  "date": "2030-01-31",
  "holdings": [
    {
      "security": { "symbol": "XMPL", "exchange": "XTSE", "isin": null, "name": "Example Canadian Equity ETF" },
      "quantity": "120",
      "price": "46.25",
      "priceDate": "2030-01-31",
      "priceCurrency": "CAD",
      "bookValue": "5011.95",
      "marketValue": "5550.00",
      "currency": "CAD"
    }
  ],
  "cash": [{ "currency": "CAD", "amount": "316.66" }]
}
```

Any past day can be asked for, or at least every month-end.

## Returns

`GET /v1/accounts/acc_01/returns?from=2030-01&to=2030-01`

```json
{
  "accountId": "acc_01",
  "currency": "CAD",
  "method": "time-weighted, after fees",
  "months": [
    {
      "month": "2030-01",
      "beginningValue": "5750.00",
      "inflows": "0.00",
      "outflows": "0.00",
      "endingValue": "5866.66",
      "returnPct": "2.03",
      "final": true
    }
  ]
}
```

`final` says whether NDEX has finished the month. `method` says how the return was calculated, so that an app can compare it with its own.

## Documents

`GET /v1/documents?from=2030-01-01`

```json
{
  "documents": [
    {
      "id": "doc_501",
      "type": "statement",
      "title": "Portfolio Statement",
      "date": "2030-01-31",
      "taxYear": null,
      "accountIds": ["acc_01"],
      "contentType": "application/pdf",
      "size": 184320
    }
  ],
  "nextCursor": null
}
```

Each document appears once and keeps its `id`, also when it covers several accounts.

## Rules for every request

- **Numbers are text,** such as `"316.66"`, so that no cent is lost in rounding.
- **Dates** are `YYYY-MM-DD`. Times are in UTC. Currencies are ISO 4217 codes.
- **Errors** have a code and a plain explanation (RFC 9457): `401` for an expired sign-in, `403` for a missing scope, `404` for an unknown account, and `429` with `Retry-After` for too many requests.
- **Changes:** new fields can be added at any time. Anything that would break an app gets a new version, `/v2`.
- **A test environment** with invented accounts lets developers start without client data.

## Where to start

Each step is useful without the next one.

1. **Repair the CSV export.** The same fields as in transactions and holdings, with the opening and closing cash for each account. It needs no API.
2. **Accounts, transactions and holdings,** with sign-in. This replaces the PDF reports.
3. **Documents and returns.**

## Questions for NDEX

1. Is an API planned already, or does one exist for advisors or firms?
2. Could it follow the Financial Data Exchange (FDX) standard? The Government of Canada [named FDX](https://www.canada.ca/en/department-finance/news/2026/11/canada-takes-next-steps-in-implementing-the-consumer-driven-banking-framework.html) as the technical standards body for open banking. The field names here are only examples, and an existing standard is better than a new one.
3. Who decides on access: NDEX, the investment firm, or the client alone?
4. Can a client register a personal app?
5. How far back does the history go, and when is a month final?
