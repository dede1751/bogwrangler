---
name: bog-start-here
description: Entry point for any work on bogwrangler, the self-hosted finance PWA. Explains how a bank statement becomes payments, labels and a dashboard, where the code lives, how to run and check it, the rules every change follows, and which task skill to load next. Use first whenever the user asks to add, change, explain or debug anything in the app, or when it is unclear which other skill applies.
---

# Bogwrangler: start here

One person uses this app every day, on a desktop and a phone, to see where
their money goes. The ledger behind it is real and there is one copy, so a wrong
import or a wrong total does more harm than a missing feature. Explain changes
by what the user will see, make them yourself, and say how you checked them.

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

Glossary of these terms and more: [references/glossary.md](references/glossary.md).

## This repository

| Path | What it is |
|---|---|
| `src/sources/` | one parser per bank, and the reader for bank feeds |
| `src/core/` | the ledger, every report and saving. No DOM, so the server and tests use it too |
| `src/ui/` | pages, dialogs and charts, as functions that return HTML strings |
| `src/main.ts` | app state, all page events, saving |
| `scripts/` | the server (`server.ts` and what it imports) and command-line tools |
| `tests/` | one file per area; `tests/fixtures.ts` builds made-up ledgers |
| `private/`, `statements/`, `maps/`, `.env` | the user's ledgers, bank files, map tiles and secrets (gitignored) |
| `dist/`, `build/` | the built frontend and server (gitignored) |

Every file, with what is in it: [references/repo-map.md](references/repo-map.md).

Facts that shape every change:
- TypeScript on Node 24, built with Vite. There is no UI framework:
  `renderApp` returns the page as a string and `render` replaces it. See `bog-ui`.
- Money is a signed integer in minor units (`-1250` is 12.50 spent) with its
  currency beside it. Dates are ISO strings and compare as text.
- Every label hangs on an entry ID. Code that changes how an ID is made
  orphans the user's labels, so it needs a migration. See `bog-imports`.
- Reports are cached per ledger, by the identity of its sections. Code that
  edits a ledger in place leaves old totals on screen. See `bog-reports`.
- `validateLedger` (`src/core/ledger-state.ts`) checks the whole ledger on every
  load and save. A new field it doesn't check can be saved broken. See `bog-storage`.
- The app reads one ledger format and has no code for older ones: a change of format
  comes with a one-off migration. See `bog-deploy`.

## Running commands

```sh
npm ci                                          # once, and after package-lock.json changes
npm test                                        # every test, a few seconds; the server tests need local ports
node --import tsx --test tests/flows.test.ts    # one file
node --import tsx --test --test-name-pattern 'yearly' tests/flows.test.ts   # matching tests only
npm run build                                   # type check, then dist/ and build/server.mjs
npm run check:statements                        # every parser against the real files in statements/
npm run check:skills                            # after editing .agents/skills, AGENTS.md or README.md
```

- `npm test` ends with `ℹ fail 0`. `npm run build` prints two warnings about
  chunk size (MapLibre and the server bundle); both are normal.
- The app at `http://localhost:8787` is the live one, in Docker. To see your
  change, run the preview on made-up data (`bog-preview`).
- `npm start` in this checkout opens the ledgers in `private/`, which the
  container also has open. Never run it here.

Policy: AGENTS.md "Agent policy" (tests, builds and previews yourself; deploys,
restarts and ledger edits when the user asks).

## Typical workflow

1. Run `git status --short`. Another session may have unfinished work here; note
   which files are already changed and leave those changes alone.
2. Load the task skill from the table below. Find the function that owns the
   behaviour, then everything that uses it: `grep -rn '<name>' src scripts tests`.
3. For a bug, write the failing test first, next to the similar ones in `tests/`.
4. Make the change, then run `npm test` and `npm run build`.
5. Look at anything visible in `bog-preview`, at desktop and phone width.
6. Deploy with `bog-deploy`, or commit, when the user asks for it.

## Which skill next

| The user wants to... | Load |
|---|---|
| install it, or start using it: a fresh clone, no `.env`, a first import | `bog-setup` |
| find out why something is wrong: a payment missing or doubled, a strange total, a failed save, a change that doesn't show | `bog-debug` |
| read a new statement format, fix a parse error, change how files merge, decide which statements are due | `bog-imports` |
| connect a bank, change what a connection fetches, or find out why it stopped | `bog-banks` |
| change what a number means: categories, transfers, repayments, trips, recurring payments, exchange rates, places | `bog-reports` |
| store something new, change the API, sign-in, saving or offline behaviour | `bog-storage` |
| change how something looks or behaves: a page, dialog, form, chart or dashboard card | `bog-ui` |
| add or change a tool that agents use, or the SQL tables | `bog-mcp` |
| run the app on made-up data and look at a change | `bog-preview` |
| deploy, back up, restore or migrate a ledger, add a user, get an agent token, download maps | `bog-deploy` |

Compound tasks load several:
- "Add a card to the dashboard": `bog-reports` (the numbers) + `bog-ui` (the card) + `bog-preview`.
- "Support a new bank": `bog-imports` + `bog-reports` (transfer matching) + `bog-ui` (Sources page).
- "Let me mark payments as X": `bog-storage` + `bog-reports` + `bog-ui` + `bog-mcp`.
- "This payment shows up twice": `bog-debug`, then `bog-imports` or `bog-banks`.

A question about the user's finances ("what did I spend on food?") isn't work on
the code. Answer it with the `bogwrangler` MCP server if it is connected.

## Rules for every change

1. **Find the owner first.** A wrong number on a card is usually decided in
   `src/core/`, by a function that other cards and the agent tools also use.
   Fixing it in the view leaves the others wrong.
2. **Use what exists.** Most reports, form controls and layouts are there
   already. Look in `src/core/` and `src/ui/html.ts` before writing a helper, and
   ask before adding a dependency.
3. **Pure functions for ledger changes.** An edit is a function
   `(ledger, ...) => Ledger` that returns new objects, like `renameTrip` in
   `src/core/organize.ts`. Saving may run it more than once.
4. **No personal data in code.** Shops, people, towns and custom categories are
   entries in the ledger, edited on the Organize page. Tests and skills use invented ones.
5. **Keep the user's work.** Labels, people, repayment links, transfer decisions
   and dashboard layouts survive every import and every change of code.
6. **Fail loudly on input.** A parser throws on a row or column it doesn't know.
   Skipping it silently would lose money from the ledger.
7. **Errors are for the user.** Messages from `src/core/` appear on screen: a
   full sentence that says what to do, such as "Unlink the repayment before
   removing its person."
8. **Comment the why**, in one line, where the code can't show it. Name tests as
   sentences that state the behaviour.

## How to answer

End every change with:
1. What the user will see differently, then which files changed and why there.
2. Whether any existing total, label or entry ID changes.
3. What you ran (tests, build, preview at both widths) and what it showed.
4. Whether it is deployed, and anything you skipped or are unsure about.
