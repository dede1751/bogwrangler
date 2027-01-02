# What each bank's files contain

What isn't obvious from the parsers. Rows shown here are invented.

| Format | Recognized by | It alone has | It lacks |
|---|---|---|---|
| `revolut-csv` | starts with `Type,Product,Started Date` | the time of paying | towns, cards, original amounts and rates |
| `revolut-pdf` | first line `CHF Statement` | towns, cards, original amounts, rates, opening and closing balance | when a payment was made (completion dates only) |
| `intesa-pdf` | `ESTRATTO CONTO N.` and `intesasanpaolo` | booking dates, balances | the bank's own category |
| `intesa-xlsx` | starts with `PK` (a ZIP file) | movements since the last quarter | balances, booking dates, punctuation inside numbers |
| `paypal-csv` | Italian header `"Data","Ora","Fuso orario"` | time, email, which top-up paid which purchase | the period it covers |
| `ubs-csv` | starts with `Account number:;` | trade, booking and value date, address, balance on each row | |
| `ubs-card-csv` | `sep=;`, then the card columns | purchase date, sector, original amount | balances, a transaction number |
| `wise-csv` | starts with `"TransferWise ID"` | both legs of an exchange, notes | |
| `intesa-api`, `paypal-api`, `revolut-api` | not files: a bank connection | the days since the last statement | see `bog-banks` |

## Revolut

- **The file name matters for the CSV.** `account-statement_2026-07-01_2026-09-30_en.csv`
  is the only place its period is printed. Renamed, it fails with
  `Keep Revolut's file name, which carries the statement period`. The app's own
  name for a downloaded original (`Revolut CHF 2026-07-01 to 2026-09-30.csv`) also works.
- CSV and PDF pair up through completion day, amount and running balance. The
  CSV prints the amount without the fee and the PDF with it, hence
  `minor(cells.Amount) - fee` in `revolutCsv`.
- The PDF has no table structure. `revolutPdf` tells columns apart by their x
  position (`text(line, 330, 410)` is money out, `410, 500` money in). If Revolut
  moves its columns, expect `Unread line at <page>:<row>` or `Unexpected currency at`.
- The sections Reverted and Pending are skipped; `Account transactions` repeats
  when Revolut moved the user between countries. The balance summary then names the new account
  `Account (E-Money)` instead of `Account (Current Account)`.
- **After a move, an export starts at the move.** Older payments are only in the files from before it.
- A CSV without movements doesn't say its currency, so the import review skips it.
- **The closing balance trap.** A PDF made on its last day closes at that moment,
  not at midnight. The parser doesn't store that balance. Storing it would make
  every later payment of that day show up as a balance mismatch.
- The account is named by currency alone (`revolut:current:CHF`). Its IBAN changes
  when Revolut moves the user, so it can't be part of the ID.

## Intesa

- pdf.js reads the thousands separator of the PDF as the control character
  `\x19`. `minor` removes it.
- Debits and credits differ only by the column they are printed in. The parser
  adds up everything and compares with the closing balance:
  `Intesa statement does not reconcile` means it read a row on the wrong side or
  missed one.
- Quarters are split by **booking** date but identified by **value** date, so two
  equal payments with the same value date can be in two files. The time of paying,
  or the transfer's code, keeps them apart. A BANCOMAT Pay fee gives that code
  after `per l'operazione` or `per l’operazione`. Both spellings must match.
- `intesaFields` reads the text of all three formats, which print the same words
  with different punctuation:

  | Text | PDF | XLSX |
  |---|---|---|
  | foreign amount | `(CTV. DI 10,20 CHF AL CAMBIO DI 1,020000)` | `(CTV. DI 1020 CHF AL CAMBIO DI 1020000)` |
  | card payment | `BAR CENTRALE ROMA 01/02- 12:00 - Carta n.4000` | `BAR CENTRALE ROMA 01/021200 Carta N.4000` |

  Every pattern there has to accept both, and the bank feed's version, which is
  cut at 140 characters. After changing one, run all of `tests/parsers.test.ts`
  and `tests/banks.test.ts`, then `check:statements`.

## PayPal

- The file must be the **Italian** activity report with **all** transactions. The
  shorter report leaves out top-ups and conversions, and purchases then count twice.
- One purchase in another currency is three or four rows: the purchase, two legs
  of `Conversione di valuta generica`, and often a bank top-up. Each leg carries
  the other's amount, so they pair as an exchange and only the purchase counts.
- A top-up (`Versamento generico con carta`, `Bonifico bancario sul conto PayPal`)
  names nobody. It gets the payee of the purchase it paid for, through
  `Codice transazione di riferimento`.

## UBS

- The account CSV starts with nine lines of `Key:;Value` before its header row.
  `Description1` holds name, street, town and country, separated by `;`.
- The card CSV is written in Windows-1252. Read as UTF-8, `Zürich` loses its ü and
  the shop its default. Rows without a `Booked` date are pending.
- The card's booking text pads its columns with spaces:
  `BAR CENTRALE            Zurich       CHE`. A wallet comes first, as in
  `TWINT  *BAR CENTRALE  Zurich  CHE`; the parser then takes the name after the `*`.
- UBS has no bank connection, so its two CSVs are the only source.

## Wise

One CSV per currency balance, and no bank connection.
