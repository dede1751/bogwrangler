---
name: bog-start-here
description: Entry point for any work on bogwrangler, the self-hosted finance PWA. Explains how a bank statement becomes payments, labels and a dashboard, how to run and check the code, the rules every change follows, and which task skill to load next. Use first whenever the user asks to add, change, explain or debug anything in the app, or when it is unclear which other skill applies.
---

# Bogwrangler: start here

One person uses this app every day, on a desktop and a phone, to see where
their money goes. The ledger behind it is real, so a wrong import or a wrong total
does more harm than a missing feature.

## Bogwrangler in one minute

- A **statement** is a file the user exports from a bank. A parser in
  `src/sources/` turns it into **observations**: everything that file says about
  each movement of money.
- The **source blob** (`src/core/sources.ts`) keeps the observations of every
  file. Observations of the same movement share an **entry ID**, so importing a
  file twice, or a CSV and a PDF of the same month, adds nothing twice.
- A **transaction** is the merged view of one entry. It is computed from the
  blob each time and never stored.
- What the user adds is stored separately, by entry ID: **annotations**
  (category, trip, description, how often it repeats) and **connections** (the
  person or business, and which receipt pays back which purchase).
- A **transfer** is a pair of transactions between the user's own accounts. It
  is neither income nor spending.
- The **ledger** is all of this plus exchange rates, trips, places and dashboard
  layouts: one JSON object. The server keeps it in SQLite, one file per user.
  The browser loads it whole, computes every report itself, and sends back the
  sections an edit changed.
- A **bank feed** fetches payments through Enable Banking for the days since the
  last statement. When a statement arrives, it replaces what the feed said.

More terms: [references/glossary.md](references/glossary.md).

Facts that shape every change:
- There is no UI framework: `renderApp` returns the page as a string. See `bog-ui`.
- Money is a signed integer in minor units (`-1250` is 12.50 spent) with its
  currency beside it. Dates are ISO strings and compare as text.
- Every label hangs on an entry ID. Code that changes how an ID is made
  orphans the user's labels, so it needs a migration. See `bog-imports`.
- Reports are cached per ledger, by the identity of its sections. Code that
  edits a ledger in place leaves old totals on screen. See `bog-reports`.
- `validateLedger` (`src/core/ledger-state.ts`) checks the whole ledger on every
  load and save. A new field it doesn't check can be saved broken. See `bog-storage`.

## Running commands

```sh
npm test                                        # every test, a few seconds; the server tests need local ports
node --import tsx --test --test-name-pattern 'yearly' tests/flows.test.ts   # matching tests only
npm run build                                   # type check, then dist/ and build/server.mjs
npm run check:statements                        # every parser against the real files in statements/
```

`npm run build` prints two warnings about chunk size (MapLibre and the server
bundle); both are normal.

## Which skill next

| The user wants to... | Load |
|---|---|
| install it, or start using it: a fresh clone, a first import | `bog-setup` |
| find out why something is wrong: a payment missing or doubled, a strange total, a failed save, a change that doesn't show | `bog-debug` |
| read a new statement format, fix a parse error, change how files merge, decide which statements are due | `bog-imports` |
| connect a bank, change what a connection fetches, or find out why it stopped | `bog-banks` |
| change what a number means: categories, transfers, repayments, trips, recurring payments, exchange rates, places | `bog-reports` |
| store something new, change the API, sign-in, saving or offline behaviour | `bog-storage` |
| change how something looks or behaves: a page, dialog, form, chart or dashboard card | `bog-ui` |
| add or change a tool that agents use, or the SQL tables | `bog-mcp` |
| run a copy of the app and look at a change | `bog-preview` |
| release, deploy, back up, restore or migrate a ledger, or fix a server that is down | `bog-deploy` |

Compound tasks load several. "Let me mark payments as X" needs `bog-storage`,
`bog-reports`, `bog-ui` and `bog-mcp`.

A question about the user's finances ("what did I spend on food?") isn't work on
the code. Answer it with the `bogwrangler` MCP server if it is connected.

## Rules for every change

`AGENTS.md` has the policy and where code goes. Beyond that:

1. **Find the owner first.** A wrong number on a card is usually decided in
   `src/core/`, by a function that other cards and the agent tools also use.
   Fixing it in the view leaves the others wrong.
2. **Pure functions for ledger changes.** An edit is a function
   `(ledger, ...) => Ledger` that returns new objects, like `renameTrip` in
   `src/core/organize.ts`. Saving may run it more than once.
3. **Fail loudly on input.** A parser throws on a row or column it doesn't know.
   Skipping it silently would lose money from the ledger.
4. **Errors are for the user.** Messages from `src/core/` appear on screen: a
   full sentence that says what to do, such as "Unlink the repayment before
   removing its person."
5. **Bugs start with a failing test**, next to the similar ones. Name tests as
   sentences that state the behaviour.
6. **Say at the end** what the user will see differently, whether any total, label or
   entry ID changes, what you ran, and what is not deployed or not checked.
