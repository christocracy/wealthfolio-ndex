/** An invented household covering every kind of row the importer supports. */
import Decimal from "decimal.js";
import type { AccountSpec, ActivitySpec, GainsAccount, HoldingLine, PositionLine, Row, SaleLine } from "./ndex-pdf";

const J = "2030/01/02", F = "2030/02/01";
const comma = (d: Decimal) => d.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
export const account = (id: string, label: string, currency: "CAD" | "USD", rows: Row[], opening = "0.00"): AccountSpec => ({
  id, label, currency, rows, opening,
  closing: comma(rows.reduce((s, r) => s.plus(r[6].replace(/,/g, "")), new Decimal(opening.replace(/,/g, "")))),
});

export const accounts = (): AccountSpec[] => [
  account("9ZZ1D", "Cash-D", "CAD", [
    [J, J, "", "CASH TRANSFER", "TFR-IN", "", "50,000.00"],
    [J, J, "CLF", "ISHARES 1-5Y LAD GOV BD", "TFR-IN", "100", "0.00"],
    ["2030/01/03", "2030/01/04", "CLF", "ISHARES 1-5Y LAD GOV BD - @AAA111 UNSOLICITED", "SELL", "-40", "720.00"],
    ["2030/01/03", "2030/01/04", "ZCS", "BMO SHORT CORP BD INDX ETF - @AAA112 UNSOLICITED", "BUY", "1,000", "-14,003.50"],
    ["2030/01/05", "2030/01/05", "", "CAD/USD 9ZZ1F @ 1.40000", "FX", "", "-14,000.00"],
    ["2030/01/10", "2030/01/10", "ZCS", "BMO SHORT CORP BD INDX ETF", "TXPDDV", "", "25.00"],
    ["2030/01/10", "2030/01/10", "ZCS", "BMO SHORT CORP BD INDX ETF", "STKDIV", "", "-25.00"],
    ["2030/01/16", "2030/01/16", "", "INTEREST TO JAN 16", "INT", "", "3.10"],
    ["2030/01/20", "2030/01/21", "ZCS", "BMO SHORT CORP BD INDX ETF", "BUY", "50", "-700.00"],
    ["2030/01/20", "2030/01/21", "ZCS", "BMO SHORT CORP BD INDX ETF -\nDAP/RAP TRANSACTION CANCELLATION\nOF JAN 20,20 UNMATCHED CANCEL", "CXLBUY", "-50", "700.00"],
    ["2030/01/20", "2030/01/21", "ZCS", "BMO SHORT CORP BD INDX ETF - DAP/RAP\nTRANSACTION AS OF JAN 20,2030", "SELL", "-50", "700.00"],
    ["2030/01/22", "2030/01/22", "", "CONT TO TFSA 9-ZZ1-N", "TO-TFS", "", "-7,000.00"],
    [F, F, "", "Advisor Fees Jan 2030", "E70", "", "-100.00"],
    [F, F, "", "Advisor Fees Jan 2030", "GS4", "", "-5.00"],
    [F, F, "", "Advisor Fees Jan 2030", "QS4", "", "-9.98"],
    [F, F, "", "CUSTODY FEE Jan/30", "A46", "", "-10.00"],
    [F, F, "", "CUSTODY GST Jan/30", "GS1", "", "-0.50"],
    [F, F, "", "CUSTODY QST Jan/30", "QS1", "", "-1.00"],
    ["2030/02/05", "2030/02/06", "", "AS REQUESTED", "EFT", "", "-5,000.00"],
    ["2030/02/12", "2030/02/12", "", "RE: 9-ZZ1-M", "HBP", "", "2,000.00"],
  ]),
  account("9ZZ1F", "Cash USD-F", "USD", [
    [J, J, "", "EFT", "ETIN", "", "5,000.00"],
    [J, J, "CLF", "CLEVELAND-CLIFFS INC", "TFR-IN", "10", "0.00"],
    ["2030/01/05", "2030/01/05", "", "CAD/USD 9ZZ1D @ 1.40000", "FX", "", "10,000.00"],
    ["2030/01/06", "2030/01/07", "XLB", "MATERIALS SEL SEC SPDR - @BBB111 UNSOLICITED", "BUY", "30", "-2,700.00"],
    ["2030/01/15", "2030/01/15", "XLB", "MATERIALS SEL SEC SPDR FOR INCOME (NRT DEDUCTED)", "DIVFI", "", "20.00"],
    ["2030/01/15", "2030/01/15", "XLB", "MATERIALS SEL SEC SPDR FED TAX WITHHELD", "DIVWT", "", "-3.00"],
    ["2030/01/25", "2030/01/25", "XLB", "STATE ST MTL SLCT SCT ETF", "SPLIT", "30", "0.00"],
    ["2030/01/16", "2030/01/16", "", "INTEREST TO JAN 16", "INT", "", "-1.25"],
    ["2030/01/08", "2030/01/08", "", "STARTUP COST ADJUSTMENT", "COST", "", "50.00"],
    ["2030/01/08", "2030/01/08", "EWL", "ISHARES MSCI SWISS ETF", "TFR-IN", "20", "0.00"],
    ["2030/01/08", "2030/01/08", "EWL", "ISHARES MSCI SWISS ETF", "COST", "-20", "950.00"],
    ["2030/01/08", "2030/01/08", "EWL", "ISHARES MSCI SWISS ETF", "COST", "20", "-1,000.00"],
  ]),
  account("9ZZ1M", "RRSP-M", "CAD", [
    [J, J, "", "CONTRIBUTION", "CONT", "", "10,000.00"],
    ["2030/01/06", "2030/01/07", "VCIT", "VANGUARD INTM CORP BD ETF - @CCC111\nCONV TO CAD @40.00 %US PR UNSOLICITED", "BUY", "10", "-1,155.00"],
    ["2030/02/12", "2030/02/12", "", "HOME BUYERS WITHDRAWAL 1", "HBP", "", "-2,000.00"],
    ["2030/02/12", "2030/02/12", "", "REG ACCOUNT WITHDRAWAL", "A41", "", "-25.00"],
  ]),
  account("9ZZ1N", "TFSA-N", "CAD", [
    ["2030/01/22", "2030/01/22", "", "CONTRIBUTION", "CONT", "", "7,000.00"],
    ["2030/02/20", "2030/02/20", "", "Advisor Fee Reimbursement", "C51", "", "4.00"],
  ]),
  account("9ZZ1P", "RESP-P", "CAD", [
    [J, "2029/12/31", "", "RESP-TFR-IN CLB", "TICLB", "", "0.00"],
    [J, "2029/12/31", "", "RESP-TFR-IN CLB", "TICLB", "", "0.00"],
    ["2030/01/07", "2030/01/07", "", "CONTRIBUTION", "CONT", "", "2,500.00"],
    ["2030/01/07", "2030/01/07", "", "CONTRIBUTION", "CONT", "", "2,500.00"],
    ["2030/02/24", "2030/02/27", "", "00000 RESP", "CESG", "", "500.00"],
  ]),
];

export const activity = (over: Partial<ActivitySpec> = {}): ActivitySpec => ({
  start: "January 1, 2030", end: "February 28, 2030", openingDate: "2029/12/31", closingDate: "2030/02/28",
  accounts: accounts(), ...over,
});

/** Holdings the scenario ends with, priced at 1.40 CAD per US dollar. */
export const positions = (): PositionLine[] => {
  const all = accounts();
  const cad = all.filter((a) => a.currency === "CAD").reduce((s, a) => s.plus(a.closing.replace(/,/g, "")), new Decimal(0));
  const usd = new Decimal(all.find((a) => a.currency === "USD")!.closing.replace(/,/g, "")).times("1.4").toDecimalPlaces(2);
  const line = (kind: PositionLine["kind"], description: string, book: Decimal.Value, market: Decimal.Value, rest: Partial<PositionLine> = {}): PositionLine =>
    ({ kind, description, book: comma(new Decimal(book)), market: comma(new Decimal(market)), gain: comma(new Decimal(market).minus(book)), income: "0.00", ...rest });
  const held = [
    line("position", "ISHARES 1-5Y LAD GOV BD", 1000, 1080, { symbol: "CLF", quantity: "60", cost: "16.6667", price: "18.00", yieldPct: "4.10%" }),
    line("position", "BMO SHORT CORP BD INDX ETF", 13303.32, 13300, { symbol: "ZCS", quantity: "950", cost: "14.0035", price: "14.00" }),
    line("position", "VANGUARD INTM CORP BD ETF", 1155, 1148, { symbol: "VCIT", quantity: "10", costCurrency: "USD", cost: "82.5000", priceCurrency: "USD", price: "82.00" }),
  ];
  const stocks = [
    line("position", "CLEVELAND-CLIFFS INC", 1000, 1050, { symbol: "CLF", quantity: "10", costCurrency: "USD", cost: "71.4286", priceCurrency: "USD", price: "75.00" }),
    line("position", "STATE ST MTL SLCT SCT ETF", 3780, 4200, { symbol: "XLB", quantity: "60", costCurrency: "USD", cost: "45.0000", priceCurrency: "USD", price: "50.00" }),
    line("position", "ISHARES MSCI SWISS ETF", 1400, 1260, { symbol: "EWL", quantity: "20", costCurrency: "USD", cost: "50.0000", priceCurrency: "USD", price: "45.00" }),
  ];
  const sum = (ls: PositionLine[], f: "book" | "market") => ls.reduce((s, l) => s.plus(l[f].replace(/,/g, "")), new Decimal(0));
  const cash = [line("cash", "Canadian Cash Balance", cad, cad), line("cash", "U.S. Cash Balance", usd, usd)];
  const all3 = [...cash, ...held, ...stocks];
  return [
    line("class", "Cash Balance", sum(cash, "book"), sum(cash, "market")), ...cash,
    line("class", "Bonds", sum(held, "book"), sum(held, "market")), ...held,
    line("class", "Stocks", sum(stocks, "book"), sum(stocks, "market")), ...stocks,
    line("total", "Totals (Including Cash Balance)", sum(all3, "book"), sum(all3, "market")),
  ];
};

/** The same in another year. Wealthfolio rejects some future dates, and counts nothing that has not happened yet. */
export const inYear = <T>(year: number, value: T): T =>
  JSON.parse(JSON.stringify(value).replace(/2030/g, String(year)).replace(/2029/g, String(year - 1))) as T;

/** What NDEX's gains reports show for it. The 100 units of CLF had cost 1,666.67, and the 10 US ones 714.29. */
export const sales = (): GainsAccount<SaleLine>[] => [
  { id: "9ZZ1D", label: "Cash-D", lines: [
    ["2030/01/04", "ISHARES 1-5Y LAD GOV BD", "-40", "729.95", "9.95", "666.67"],
    ["2030/01/21", "BMO SHORT CORP BD\nINDX ETF", "-50", "700.00", "", "700.18"],
  ] },
];
export const holdings = (): GainsAccount<HoldingLine>[] => [
  { id: "9ZZ1D", label: "Cash-D", lines: [
    ["CLF", "ISHARES 1-5Y LAD GOV BD", "60", "16.6667", "1,000.00", "1,080.00"], ["ZCS", "BMO SHORT CORP BD INDX ETF", "950", "14.0035", "13,303.32", "13,300.00"],
  ] },
  { id: "9ZZ1F", label: "Cash USD-F", currency: "USD", lines: [
    ["CLF", "CLEVELAND-CLIFFS INC", "10", "71.4290", "714.29", "750.00"], ["XLB", "STATE ST MTL SLCT SCT ETF", "60", "45.0000", "2,700.00", "3,000.00"],
    ["EWL", "ISHARES MSCI SWISS ETF", "20", "50.0000", "1,000.00", "900.00"],
  ] },
  { id: "9ZZ1M", label: "RRSP-M", lines: [["VCIT", "VANGUARD INTM CORP BD ETF", "10", "115.5000", "1,155.00", "1,148.00"]] },
];
