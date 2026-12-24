# Glossary

The words the code and the app use, and where each one is defined.

## Money coming in

| Term | Meaning | In the code |
|---|---|---|
| Statement, file | an export the user downloads from a bank and imports | `RawDocument` |
| Format | one kind of file, such as `revolut-csv`. Each has one parser | `formats` in `src/core/sources.ts` |
| Movement | one line on a statement: money entering or leaving an account | |
| Observation | what files of one format say about one movement | `Observation` |
| Entry ID | the movement's ID, a hash of account, date, amount and a discriminator. The same from every file that lists it | `identify` |
| Anchor, discriminator | the date and the extra field (running balance, bank reference) that go into the entry ID | `identities` |
| Twins | two movements alike in every field of the ID. They are numbered | `identify` |
| Alias | an entry ID that turned out to be the same movement as another | `aliases` |
| Coverage | the days for which a file lists every movement of an account | `RawDocument.coverage` |
| Source blob | every account, document, observation and balance, merged | `Blob` |
| Feed | what a bank connection fetched, kept as a document that grows. Its format ends in `-api` | `isFeed` |
| Orphan | an edit whose payment is in no file any more | `sourceIssues` |

## Payments and labels

| Term | Meaning | In the code |
|---|---|---|
| Transaction, payment | the merged view of one entry. "Payment" in the app, `Transaction` in the code | `allTransactions` |
| Annotation | the user's label on one payment | `annotations.transactions` |
| Statement default, rule | a label for every payment with one statement name | `annotations.rules`, `ruleKey` |
| Payee default | a label for every payment of one person or business, per direction | `payeeDefault` |
| Cadence | how often a payment repeats: once, monthly, advance (monthly, paid ahead) or yearly. "Repeats" in the app | `Annotation` |
| Payee | the person or business a payment is with | `payeeFor` |
| Other names, aliases | more names a statement may print for a person, business or place | `aliases` |
| Principal | an amount without its fee | `principal` |
| Internal | moves money between own accounts: a leg of a confirmed transfer, a payment a transfer rule covers, or a PayPal top-up | `internalTransactionIds` |
| Transfer rule | "outgoing payments of this bank with this text go to that bank", from a start date | `transferRules` |
| Repayment | money someone paid back, linked to a purchase or a trip | `Repayment` |
| Commercial refund | money a shop returned, linked to its purchase | `isCommercialRefund` |
| Shared | a purchase with a repayment linked to it | |
| Trip, unnamed holiday | the holiday group of an expense, with or without a name | `tripId`, `holiday` |
| Contribution | money paid into an investment account that has no statements | `isContribution` |
| Quote | one exchange rate for one day | `FxQuote` |

## The app

| Term | Meaning | In the code |
|---|---|---|
| Section | one top-level field of the ledger, saved as one row | `ledgerFields` |
| Revision | a number that rises with every save. The ETag | `scripts/ledger-store.ts` |
| Card, widget | one box on the dashboard | `widgetTitles` |
| Profile | the desktop or the phone layout; each has its own cards | `DashboardProfile` |
| Variant, choice | a card's setting, such as income or expenses in the sunburst | `optionDefaults` |
| Basis | whether a yearly bill counts when paid (`booked`) or is spread over its year (`allocated`) | `cashFlows` |
| Net out repayments | whether a linked repayment lowers the purchase or counts as income | `netRepayments` |
| Drill-down | the payments behind a chart part, opened by a click | `flowSelection` |
| Agent | an AI client that reads or edits the ledger over MCP | `scripts/mcp.ts` |
