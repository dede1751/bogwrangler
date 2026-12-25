---
name: bog-reports
description: The rules behind every number bogwrangler shows, and how to change one safely. Covers how a payment gets its category, payee, reporting date and value in CHF or EUR, internal transfers and transfer rules, repayments, refunds and trips, recurring and yearly payments, investments, balances, category movers, spending pace, places and the map, and the report cache (derived, perTransaction). Use when a report or dashboard figure is added or changed, when the user asks why something counts as spending or as a transfer, or when a rule for categories, transfers, repayments, rates or places must change.
---

# Reports

Every number comes from a function in `src/core/` that takes the ledger and
returns plain values. The dashboard, the Organize page and the agent tools call the
same functions, so a rule changed there changes everywhere, and a rule changed
in a view makes two places disagree.

## Which function decides it

| Question | Function | File |
|---|---|---|
| Which category, trip and cadence does this payment have? | `resolveAnnotation` | `src/core/categories.ts` |
| Whose payment is it? | `payeeFor` (`personFor`, then `businessFor`) | `src/core/categories.ts` |
| Which name is shown? | `transactionLabel` | `src/core/people.ts` |
| Which day does it count on? | `reportedOn`, from `transactionDate` | `src/core/categories.ts`, `src/core/dates.ts` |
| Is it between own accounts? | `internalTransactionIds` | `src/core/transfers.ts` |
| What is it worth in CHF or EUR? | `transactionValueIn` | `src/core/fx.ts` |
| What was paid back? | `repaidPurchases` | `src/core/people.ts` |
| Income, expenses, transfers and how they flow | `cashFlows` | `src/core/flows.ts` |
| Balances over time | `balanceHistory` | `src/core/insights.ts` |
| Which town was it in? | `paymentPlaces` | `src/core/places.ts` |

Summary, Sankey, Expense breakdown, Sunburst, Top payees and the monthly charts
all come from `cashFlows` with the same period, currency, bank and basis, so
their totals agree. Keep a new one on it too.

## How a payment is labelled

The first that exists wins, for all fields together:

| Order | Source | Set in | Stored in |
|---|---|---|---|
| 1 | the payment's own label | the payment editor | `annotations.transactions[<entry ID>]` |
| 2 | the default of its statement name | Organize, Statement-only defaults | `annotations.rules[ruleKey]` |
| 3 | the default of its person or business, for that direction | Organize, People or Businesses | `annotations.rules[payeeDefaultKey]` |

- **Person before business.** A person matches by name, in any word order and
  without accents. A business matches when its name or another name of it
  **starts** the payee text as whole words, longest name first, after dropping a
  card processor's prefix or store number (`SumUp *`, `0123`).
- When a person is the payee and has no default for expenses, the default of the
  business that the text matches applies.
- To label many payments of one shop, set the default on its business. A label on each
  payment works too, but the next payment then arrives without one.
- Categories, people, businesses, trips and places have stable IDs, so renaming
  one touches no payment. A renamed or merged person, business or place keeps its
  old names as other names, since statements go on printing them.

## Which day and which value

A payment counts on the day it was paid, else its value date, else its booking
date. `transactionValueIn` then takes the first of these that exists:

| Order | Value in the reporting currency | Example |
|---|---|---|
| 1 | the amount itself | CHF paid, CHF report |
| 2 | the original amount the statement prints | EUR 20.00 paid with a CHF card, EUR report |
| 3 | the rate a bank feed gives, if within 3 % of that day's rate | a Revolut payment not yet on a statement |
| 4 | the ECB rate for the booking date, or the last one up to 7 days before | everything else |
| - | `undefined` | **no rate**: count it as missing and let the card say so |

Never turn `undefined` into 0 or 1. Add possibly missing values with `sumKnown`
(`src/core/money.ts`), which returns `undefined` for the sum. Balances use
`balanceValueIn` instead: the latest rate up to 31 days old.

## What counts as spending

| The payment is... | Counts as | Rule |
|---|---|---|
| a purchase or a bill | expense, on its reporting day | |
| a yearly bill, with "Spread yearly bills" on | a twelfth in each month of the year after it | `subscriptionSlice` |
| a leg of a confirmed transfer | nothing; its fee is an expense under Bank fees | `cashFlowAmount` |
| covered by a transfer rule | nothing | `transferRules` |
| a PayPal top-up from a bank or card | nothing, even if the bank's side is missing | `isPayPalFunding` |
| paid into an investment account without statements | kept, not spent: its own group in the Sankey | `isContribution` |
| a purchase someone paid back, with "Net out repayments" on | the part not paid back | `repaidPurchases` |
| the same, with it off | the whole purchase; the receipt is income | |
| part of a trip or holiday | an expense in the Holiday group, within its category. In trip totals always net of repayments | `hasHolidayLabel`, `tripExpenses` |

## Internal transfers

`findTransfers` pairs an outgoing and an incoming payment of the same principal
(amount before fees), or whose printed original amounts match across currencies,
up to 4 days apart (7 for a PayPal or Revolut top-up). What it knows about the pair decides what happens:

| Evidence | Result |
|---|---|
| the counterparty's account number is one of the user's; both legs are exchanges; a provider's own text for a top-up or withdrawal (Revolut, Wise, PayPal) | `high`: a transfer at once |
| two payments of kind `transfer` with equal amounts and nothing more | `possible`: waits on the Internal transfers page |
| a leg that fits more than one pair | `possible`, for each |
| a leg linked as a repayment or refund | `possible`, whatever the evidence |

- A pair counts once, on the outgoing payment's day, or on the incoming one's
  when the dashboard shows only the receiving bank. A payment that came back to
  the same account is internal too, but draws no flow.
- What the user decides beats all of it. `transferDecisions` confirms or rejects
  a detected pair; `transferLinks` pairs two payments by hand.
- To recognize a new provider, add its texts to `findTransfers` with a reason
  that the review page can show, like `revolutFunding`, and test it in
  `tests/core.test.ts`. Equal amounts alone are never enough: people pay back
  round sums.
- **Transfer rules** are for a side that no statement ever lists. A rule says: from this
  bank, to that bank, with this text, since this day. The start date matters:
  earlier payments may be the only record of what was bought. A rule never
  covers a fee, a payment with a repayment, or a pair the user separated.

## Repayments, refunds and trips

- A receipt pays back **one or more purchases, or a trip**. Each link takes what the
  receipt has left, up to what the purchase has left to pay back, converted at the
  receipt's booking date. What stays unlinked (`unlinkedAmount`) counts as income.
- A repayment needs a person on the receipt. A refund needs none, and labels the
  receipt Commercial refund. All links of one receipt are of the same type.
- A trip repayment covers the same share of each of the trip's purchases, up to
  what they still cost.
- `validateConnections` (`src/core/people.ts`) enforces this on every save: at most the
  purchase's amount, only outgoing external purchases, existing people and trips.
- `linkMatches` (`src/core/links.ts`) ranks what to suggest. It never links by itself.
- A trip counts in the year of its latest expense. Unnamed holidays are grouped
  by how close together they are.

## Recurring payments

- Only payments marked monthly, monthly in advance or yearly, by a label or a
  default, are recurring. **Nothing is detected.** Don't add detection without asking.
- `recurringPayments` (`src/core/insights.ts`) shows a monthly one at its
  latest price until its next charge is over a month late, as far as its account's
  statements reach, and a yearly one for 380 days, at a twelfth. Installments of a yearly bill in one month add up.
- `month` in an annotation says which month an early or late payment is for. It is
  stored only when it differs from what the date implies (`monthFor`). Reports then
  count the payment in that month; its shown date and the balances don't move.

## Balances and trends

- `balanceHistory` takes the last balance a statement prints before each month's
  end and adds what was booked since. An investment account without statements
  shows the total paid in, **not its market value**.
- `categoryMovers` compares a month with up to three earlier ones that have
  statements; while the month runs, all are cut to the same day.
- `spendingPace` does the same day by day. With a year selected, `yearlyPace` draws each
  earlier year that statements cover completely instead of an average.
- `categoryVisits` counts one-off payments and their average price, without repeating
  bills and fees. A year is compared with the same days of the year before, a month
  with those of up to three earlier ones, and only where statements cover them completely.

Towns, areas, the calendar and the globe: [references/places.md](references/places.md).

## The cache

Reports are computed once per ledger. `derived` (`src/core/memo.ts`) keeps a
result while the sections it may read are the same objects:

```ts
// One result per ledger. The name must be unique in the whole app.
export const sourceIssues = (ledger: Ledger) => derived(ledger, "sourceIssues", () => findSourceIssues(ledger));

// One per payment.
export const payeeFor = (ledger: Ledger, transaction: Transaction) => perTransaction(ledger, "payee", transaction,
  () => personFor(ledger, transaction) || businessFor(ledger, transaction));

// With arguments: keep a map per ledger, keyed by all of them.
const cache = derived(ledger, "cash flows", () => new Map());
return getOrAdd(cache, JSON.stringify([period.from, period.to, currency, source, basis]), () => compute());
```

**The cache trap.** The cache compares sections by identity, not content.
- Code that edits a ledger or a returned `Map` or `Set` in place changes it for
  every other caller, and the total on screen stays the old one. Return new objects.
- A new ledger section that a report reads must be listed in `fields` in that
  file. Without it, edits to that section don't reach the reports.
- An argument left out of the key gives one period's numbers for another.

## Add or change a rule

1. Find every user: `grep -rn '<name>' src scripts`. `scripts/agent-data.ts` often is one.
2. Write the case as a test first, with invented payments:

   | Area | Test file |
   |---|---|
   | income, expenses, yearly bills, transfers in flows, investments | `tests/flows.test.ts` |
   | transfer matching, categories, validation | `tests/core.test.ts` |
   | linking, trip repayments | `tests/links.test.ts` |
   | people, businesses, refunds | `tests/people.test.ts` |
   | trips, movers, visits, pace, balances, recurring | `tests/dashboard.test.ts` |
   | exchange rates | `tests/fx.test.ts` |
   | towns, areas, calendar | `tests/places.test.ts` |

3. Change the function. If agents are told about the rule (`instructions` or a
   tool's description in `scripts/mcp.ts`), update that text (`bog-mcp`).
4. Compare the real totals before and after, if the user agreed to a change that
   moves them: `report` with `report: "months"` of the `bogwrangler` MCP server
   gives the live figures under the deployed rules. After the deploy, run it again.

## Answer with

1. The rule in one plain sentence, and the function and file that hold it.
2. Which existing totals move and why, with an invented example before and after.
3. The test that covers it.
