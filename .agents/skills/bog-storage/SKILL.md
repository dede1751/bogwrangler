---
name: bog-storage
description: How bogwrangler stores and saves the ledger, from a click to SQLite. Covers updateLedger and conflicting saves, partial saves, the server's API with its status codes, SQLite tables and revisions, statement files and undo, users, sign-in, sessions and cookies, the service worker, offline behaviour and updates, and the steps to add a ledger field or an endpoint. Use when something new must be stored, an endpoint is added or changed, sign-in or caching is involved, or two devices must work on the same ledger.
---

# Storage and saving

```
click ─► save(change, notice)            src/main.ts
      ─► updateLedger(change)            src/core/storage.ts    runs change, sends the sections that differ
      ─► PATCH /api/ledger, If-Match     scripts/server.ts      merges them, validateLedger, commit
      ─► store.save(revision, ...)       scripts/ledger-store.ts   one SQLite transaction
      ◄─ 204 with the new ETag; other devices load it within 30 seconds
```

There is no partial loading: the browser holds the whole ledger, and
`validateLedger` (`src/core/ledger-state.ts`) runs on it at both ends.

## Where does it go?

| What you want to keep | Put it in | Example |
|---|---|---|
| something about one payment | `annotations.transactions` or `connections.transactions`, under its entry ID | `description`, `month` |
| something about a person, business, trip or place | its record, under a stable ID from `newId` | `Business.location` |
| a list the user edits | a ledger section with a tab on Organize | `places` |
| how the dashboard looks | `dashboard` (cards) or `dashboardOptions` (a card's variant), per profile | `optionDefaults` |
| a setting of this device | `localStorage`, through `savePreference` in `src/main.ts` | theme, hidden amounts |
| where the user is in the app | `AppState`, kept per user in `sessionStorage` until the tab closes | filters, open page |
| a secret, or state of the server | its own SQLite table, never the ledger | `banks` |
| something that can be computed | **nothing**: compute it with `derived` (`bog-reports`, "The cache") | every total |

The ledger is sent to every browser and written to the export. Whatever is in
it, the user's devices and agents can read.

## Saving from the browser

An edit is a function of the ledger, passed to `save`:

```ts
save((current) => renameTrip(current, trip, text("name")), "Trip saved.", form);
```

- **`change` runs again on conflict.** If another device saved first, the server
  answers 412. `updateLedger` loads the new ledger and calls `change` with it, up
  to five times. So use only the ledger it gets as argument. This loses the other
  device's edit:
  ```ts
  save(() => renameTrip(state.ledger, trip, name), "Trip saved.");   // wrong: an old ledger
  ```
- **Only differences travel.** Changed sections go whole. For `annotations` and
  `connections` only the changed payments go, as `transactionChanges`, with
  `null` for a removed one.
- **A lost answer is safe.** A save gets three tries of 10 seconds. If the first
  had arrived after all, the repeat gets 412, and the client sees that the
  server's ledger already has the change.
- An error thrown in `change` or by the server's check appears on the page, and
  the form keeps what the user typed. Write it for the user (`bog-start-here`, rule 7).

## The server

HTTP is in `scripts/server.ts`, SQLite in `scripts/ledger-store.ts`. The server
bundle contains both; the browser contains neither.

| Path | Method | Does |
|---|---|---|
| `/api/health` | GET | 204, without a session. Used by Docker |
| `/login`, `/api/login`, `/api/logout`, `/api/session` | | sign-in page, sign in, sign out, the user's name |
| `/api/ledger` | GET | the ledger, with an `ETag`; 304 if unchanged |
| `/api/ledger` | PATCH | saves sections; needs `If-Match` |
| `/api/sources/undo` | POST | restores sources before the last import; send the revision on screen, never a fresh one |
| `/api/files`, `/api/files/<id>` | GET, POST | the original statements |
| `/api/export` | GET | the ledger as readable JSON, with resolved labels |
| `/api/banks`, `/api/banks/<action>` | GET, POST | bank connections (`bog-banks`) |
| `/mcp`, `/mcp/upload/<import>/` | POST, PUT | agents (`bog-mcp`) |
| `/maps/<file>` | GET | map tiles, by byte range |

| PATCH answers | When |
|---|---|
| 204 | saved; the new `ETag` is in the headers |
| 412 | the ledger has a newer revision |
| 422 | `validateLedger` refused the result, or the body names an unknown section. The body has the message |
| 428, 415, 413 | no `If-Match`; not JSON; over 64 MB |

Code that runs on the server (bank fetches, agent tools) saves through `edit`
in `scripts/server.ts`, which validates and retries like the client. Don't call
`store.save` directly: the server's copy of the ledger would go stale.

To add an endpoint, put it after the session check in `handle`, answer errors
with `reply(response, <status>, "<sentence for the user>")`, refuse a body over a
limit with `readBody`, and test it in `tests/server.test.ts`, also without a session.

## SQLite

One file per user in `BOGWRANGLER_USERS`: `private/users/<name>.sqlite`.

| Table | Holds |
|---|---|
| `revision` | one number that rises with each save; the `ETag` comes from it |
| `ledger_sections` | one row of JSON per section in `ledgerFields` |
| `sources_history` | `sources` from before each of the last five imports, for undo |
| `files` | the original statements, gzipped, by the SHA-256 of their content |
| `banks` | Enable Banking key and sessions: **secret** |

- A save raises `revision` only if it is still the expected one, in the same
  transaction as the sections. That check is what makes conflicts safe.
- `updateLedger(change, files)` uploads originals before each import attempt.
  A competing import can prune them before the ledger PATCH, so a retry must
  send them again. Imports and undos keep files named in the current ledger
  or any undo copy. Undo keeps what bank feeds fetched since (`withFeeds`).
- **The bind mount trap.** The container sees these files through Docker's bind
  mount, where SQLite's locks don't reach the host. Two processes writing at once
  reuse the same free pages; that destroyed the `connections` section once.
  Reading with `?mode=ro` is safe. See `bog-deploy` before writing.

## Sign-in

- `npm run add-user` prints `name:scrypt:...` for `BOGWRANGLER_USERS`. Nothing
  about users is stored elsewhere.
- The session cookie is signed with a key made from the password's hash, so a new
  password signs out every device and replaces the agent token.
- The tab echoes `X-Bogwrangler-User` from the first API response. A different
  login in another tab gives 401 before a pending save can reach that ledger.
- Cookies are `HttpOnly`, `SameSite=Strict` and `Secure`. `BOGWRANGLER_INSECURE_COOKIE=1`
  drops `Secure`, for plain HTTP on this machine only. Sessions last 90 days and
  renew when used in their last 60.
- Ten wrong passwords in 15 minutes lock sign-in for that name. Unknown names share
  one count and take as long to refuse, so nobody learns which names exist.
- Without a session the server gives only the sign-in page, the health check, the
  install files, the service worker and the page a bank returns to.

## Offline and updates

- `src/service-worker.js` keeps a copy of the built interface. It never caches
  `/api/` or `/maps/`, so without the server the app opens but shows no payments.
- The page itself comes from the network. If that takes over 2.5 seconds, it
  opens from the copy, which can be the previous version. The copy of the version
  before is kept, so that a page still open can load its remaining parts.
- `vite.config.ts` writes the list of files to cache into `dist/sw.js` at build time.
  There is no service worker under `npm run dev`.

## Add a ledger field

| Step | File | Without it |
|---|---|---|
| 1. Type it, optional if old ledgers lack it | `src/core/model.ts` | |
| 2. For a new section, add it to `ledgerFields` | `scripts/ledger-store.ts` | the save answers 422 `Invalid ledger update.` |
| 3. Check its shape, and that IDs it names exist | `validateLedger` | broken data is saved and fails much later |
| 4. If a report reads a new section, add it to `fields` | `src/core/memo.ts` | totals don't change after an edit |
| 5. If it holds IDs of payments or items, handle their deletion and merging | `src/core/organize.ts`, `editedKeys` in `src/core/ledger.ts` | it points at something deleted |
| 6. If the export should resolve it to a name | `exportLedger` in `scripts/server.ts` | |
| 7. If agents should see or set it | `scripts/mcp.ts`, `scripts/agent-data.ts` | `bog-mcp` |

A new meaning or shape for an existing field needs a migration instead
(`bog-deploy`, "Migrate a ledger"). There is no code that reads two shapes.

## Check the result

```sh
node --import tsx --test tests/server.test.ts tests/offline.test.ts tests/core.test.ts
```

`tests/server.test.ts` has a real server on a temporary ledger, two clients and
conflicts between them; copy the test closest to yours, such as "independent
edits retry conflicts and clients observe each other's saved changes". Then
open the preview (`bog-preview`) in two windows, edit two different payments
at the same time, and check that both edits are there after a reload.

## Answer with

1. What is stored, in which section or table, and what a ledger without it does.
2. What happens when two devices save at once.
3. Whether a migration is needed. If so, that it hasn't been run yet.
