# Repo map

What each file is for. Find a function with `grep -rn 'function <name>' src scripts`.

## `src/sources/`: reading files

| File | What it does |
|---|---|
| `src/sources/index.ts` | `parse`, `parseAll`: picks the parser from the content |
| `src/sources/common.ts` | shared parser helpers: `records`, `minor`, `document` |
| `src/sources/intesa.ts` | Intesa quarterly PDF and XLSX export |
| `src/sources/paypal.ts` | PayPal activity CSV |
| `src/sources/revolut.ts` | Revolut CSV and PDF |
| `src/sources/ubs.ts` | UBS account CSV and card CSV |
| `src/sources/wise.ts` | Wise CSV |
| `src/sources/enablebanking.ts` | bank feed rows to observations |

## `src/core/`: ledger and reports

| File | What it does |
|---|---|
| `src/core/model.ts` | types: `Ledger`, `Transaction`, `SourceId` |
| `src/core/sources.ts` | source blob: entry IDs, merging, feed matching, checks |
| `src/core/ledger.ts` | transactions, accounts and dates derived from the blob |
| `src/core/ledger-state.ts` | `validateLedger`, `previewImport`, `applyImportDraft` |
| `src/core/storage.ts` | the browser's loading and saving: `updateLedger` |
| `src/core/memo.ts` | report cache per ledger revision: `derived`, `perTransaction` |
| `src/core/imports.ts` | `labelImport`: labels for new movements |
| `src/core/statements.ts` | which statements are due |
| `src/core/banks.ts` | bank connection types the browser and server share |
| `src/core/categories.ts` | categories, defaults, `resolveAnnotation` |
| `src/core/people.ts` | people, businesses, `payeeFor` |
| `src/core/organize.ts` | renaming, merging and deleting on the Organize page |
| `src/core/links.ts` | suggestions for repayments, refunds and transfers |
| `src/core/transfers.ts` | detecting and deciding internal transfers |
| `src/core/flows.ts` | `cashFlows`: income, expenses, repayments, trips |
| `src/core/fx.ts` | exchange rates and amounts in a reporting currency |
| `src/core/insights.ts` | data of most cards: `dashboardMonths`, `balanceHistory`, `categoryMovers`, `categoryVisits`, `recurringPayments`, `holidayTrips` |
| `src/core/spending-pace.ts` | daily spending against earlier months or years |
| `src/core/investments.ts` | money paid into investment accounts |
| `src/core/subscriptions.ts` | spreading a yearly bill over its year: `subscriptionSlice` |
| `src/core/places.ts` | towns, regions, areas, the calendar |
| `src/core/gazetteer.ts` | finding the ledger's towns in statement text, distances |
| `src/core/dashboard.ts` | cards, layouts and card options |
| `src/core/dates.ts`, `src/core/period.ts`, `src/core/money.ts` | date, period and amount helpers |
| `src/core/identity.ts` | hashing for IDs |
| `src/core/pdf.ts` | text out of a PDF |

## `src/ui/` and the app shell

| File | What it does |
|---|---|
| `src/main.ts` | state, `render`, `act`, `save`, all page events |
| `src/ui/view.ts` | `renderApp`: header, pages, the dashboard's cards |
| `src/ui/html.ts` | shared markup: `escape`, `moneyLabel`, `option`, `empty` |
| `src/ui/dashboard.ts`, `src/ui/insights.ts`, `src/ui/sankey.ts` | charts and card contents |
| `src/ui/dashboard-edit.ts`, `src/ui/widget-layout.ts`, `src/ui/widget-gestures.ts` | layout editor, card packing, dragging and resizing |
| `src/ui/places.ts`, `src/ui/globe.ts` | place cards; the only code that loads MapLibre |
| `src/ui/organize.ts`, `src/ui/people.ts` | Organize page |
| `src/ui/annotations.ts`, `src/ui/links.ts` | payment editor, link dialog |
| `src/ui/sources.ts` | Sources page and import review |
| `src/ui/select.ts`, `src/ui/period.ts`, `src/ui/overlays.ts` | searchable selects, the month picker, tooltips and dialogs |
| `src/ui/flags.ts`, `src/ui/logo.svg` | country flags, logo |
| `src/style.css` | all styles; colours are variables with light and dark values |
| `src/service-worker.js` | offline copy of the interface |
| `src/vendor.d.ts` | types for packages without any |

## `scripts/`: server and tools

| File | What it does |
|---|---|
| `scripts/server.ts` | HTTP: files, API, `edit()`, bank fetch timer |
| `scripts/ledger-store.ts` | SQLite: sections, revisions, import history, files |
| `scripts/auth.ts` | passwords, session cookies, agent tokens |
| `scripts/banks.ts` | Enable Banking requests and state |
| `scripts/mcp.ts` | the agent endpoint and its tools |
| `scripts/agent-data.ts`, `scripts/agent-sql.ts` | reports and SQL for agents |
| `scripts/add-user.ts` | makes a `BOGWRANGLER_USERS` entry |
| `scripts/check-statements.ts` | parsers against real files |
| `scripts/fetch-maps.sh` | downloads map tiles |

## `tests/`

`tests/fixtures.ts` builds ledgers and statements: `movement`, `statement`,
`ledger`, `blob`, `labels`, `rows`, `fxQuote`, `withPlaces`, `town`. Test files
follow the areas above (`tests/parsers.test.ts`, `tests/sources.test.ts`,
`tests/flows.test.ts`, `tests/view.test.ts`, ...). `tests/server.test.ts` and
`tests/mcp.test.ts` start a real server on a temporary ledger.

## At the root

`vite.config.ts` builds the frontend and the service worker's file list, and
proxies `npm run dev` to the server. `.dockerignore` lists what may enter the
image: a new server script has to be added there. `Dockerfile` runs the tests
and the build.
