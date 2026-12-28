# NDEX activity codes

NDEX publishes no code list, so each meaning comes from the reports. *Confirmed* means balances or paired rows prove it. *Inferred* means it fits, but NDEX or your advisor should confirm it.

An unknown code blocks the import. It is never guessed or dropped. Every imported activity keeps its original code, text, amounts, page and row.

| Code | Meaning | In Wealthfolio | Confidence |
| --- | --- | --- | --- |
| `BUY` | Purchase | BUY | Confirmed |
| `SELL` | Sale | SELL | Confirmed |
| `CXLBUY` | Cancelled purchase | Not imported, with the trade it cancels | Confirmed |
| `CXLSELL` | Cancelled sale | Not imported, with the trade it cancels | Inferred |
| `TXPDDV` | Canadian distribution | DIVIDEND | Confirmed |
| `DIV` | Dividend, no tax withheld | DIVIDEND | Confirmed |
| `DIVFI` | US dividend before withholding tax | DIVIDEND, net of the tax | Confirmed |
| `DIVWT` | US withholding tax | Tax on that DIVIDEND | Confirmed |
| `STKDIV` | Reinvested (non-cash) distribution | ADJUSTMENT (notional distribution): raises cost, moves no cash | Confirmed |
| `INT` | Interest | INTEREST, or FEE (interest charge) when negative | Confirmed |
| `CXLINT` | Interest reversal | CREDIT, or FEE when negative | Inferred |
| `FX` | Currency conversion | TRANSFER_OUT and TRANSFER_IN, linked | Confirmed |
| `E70` | Management fee | FEE (management fee) | Confirmed |
| `GS4` | GST on management fee | TAX | Confirmed |
| `QS4` | QST on management fee | TAX | Confirmed |
| `A46` | Custody fee | FEE | Confirmed |
| `GS1` | GST on custody or service fee | TAX | Confirmed |
| `QS1` | QST on custody or service fee | TAX | Confirmed |
| `A41` | Registered account withdrawal fee | FEE | Confirmed |
| `C51` | Management fee refund | CREDIT (refund) | Confirmed |
| `ETIN` | Electronic deposit | DEPOSIT | Confirmed |
| `EFT` | Electronic withdrawal | WITHDRAWAL | Confirmed |
| `CONT` | Registered plan contribution | DEPOSIT, or TRANSFER_IN when paid from another account here | Confirmed |
| `TO-FHS` | Contribution sent to an FHSA | TRANSFER_OUT, linked | Confirmed |
| `TO-TFS` | Contribution sent to a TFSA | TRANSFER_OUT, linked | Confirmed |
| `TO-RSP` | Contribution sent to an RRSP | TRANSFER_OUT, linked | Confirmed |
| `DEREG` | Registered plan withdrawal | TRANSFER_OUT and TRANSFER_IN, linked, or WITHDRAWAL | Confirmed |
| `HBP` | Home Buyers' Plan withdrawal | TRANSFER_OUT and TRANSFER_IN, linked, or WITHDRAWAL | Confirmed |
| `TFR-IN` | Transfer in | TRANSFER_IN or TRANSFER_OUT, linked when both sides are here | Confirmed |
| `TFROUT` | Transfer out | TRANSFER_IN or TRANSFER_OUT, linked when both sides are here | Confirmed |
| `SPLIT` | Stock split | SPLIT | Confirmed |
| `COST` | Book cost correction | Not imported; supplies the book cost of a transfer | Confirmed |
| `CESG` | Canada Education Savings Grant | DEPOSIT, external | Confirmed |
| `QESI` | Quebec Education Savings Incentive | DEPOSIT, external | Confirmed |
| `C01` | Small cash adjustment | CREDIT, or FEE when negative | Inferred |
| `N09` | Balance write-off | CREDIT, or FEE when negative | Confirmed |
| `TICLB` | RESP history: Canada Learning Bond | Not imported; must carry no cash or units | Inferred |
| `TIHIST` | RESP history: transfer in | Not imported; must carry no cash or units | Inferred |
| `TIHIST2` | RESP history: beneficiary transfer in | Not imported; must carry no cash or units | Inferred |
| `QIHIST` | RESP history: QESI transfer in | Not imported; must carry no cash or units | Inferred |
| `QCFILE` | RESP: QESI filing | Not imported; must carry no cash or units | Inferred |

To add a code, add it to `src/normalization/codes.ts` with its evidence, and a row that uses it to `tests/support/scenario.ts`.
