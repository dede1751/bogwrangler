# Glossary

Words that `bog-start-here` doesn't explain, and where each one is defined.

## Money coming in

| Term | Meaning | In the code |
|---|---|---|
| Anchor, discriminator | the date and the extra field (running balance, bank reference) that go into the entry ID | `identities` |
| Twins | two movements alike in every field of the ID. They are numbered | `identify` |
| Alias | an entry ID that turned out to be the same movement as another | `aliases` |
| Coverage | the days for which a file lists every movement of an account | `RawDocument.coverage` |
| Feed | what a bank connection fetched, kept as a document that grows. Its format ends in `-api` | `isFeed` |
| Orphan | an edit whose payment is in no file any more | `sourceIssues` |

## Payments and labels

| Term | Meaning | In the code |
|---|---|---|
| Default | the label for payments of a person or business that have none of their own | `expense` and `income` of `Payee` |
| Cadence | how often a payment repeats: once, monthly, advance (monthly, paid ahead) or yearly. "Repeats" in the app | `Annotation` |
| Other names, aliases | more names a statement may print for a person, business or place | `aliases` |
| Principal | an amount without its fee | `principal` |
| Internal | moves money between own accounts: a leg of a confirmed transfer, a payment a transfer rule covers, or a PayPal top-up | `internalTransactionIds` |
| Transfer rule | "outgoing payments of this bank with this text go to that bank", from a start date | `transferRules` |
| Commercial refund | money a shop returned, linked to its purchase | `isCommercialRefund` |
| Shared | a purchase with a repayment linked to it | |
| Trip, unnamed holiday | the holiday group of an expense, with or without a name | `tripId`, `holiday` |
| Contribution | money paid into an investment account that has no statements | `isContribution` |

## The app

| Term | Meaning | In the code |
|---|---|---|
| Section | one top-level field of the ledger, saved as one row | `ledgerFields` |
| Profile | the desktop or the phone layout; each has its own cards | `DashboardProfile` |
| Variant, choice | a card's setting, such as income or expenses in the sunburst | `optionDefaults` |
| Basis | whether a yearly bill counts when paid (`booked`) or is spread over its year (`allocated`) | `cashFlows` |
