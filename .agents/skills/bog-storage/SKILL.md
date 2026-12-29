---
name: bog-storage
description: Use when bogwrangler must store something new, when an API endpoint is added or changed, and for saving, conflicts between devices, undo, sign-in, sessions, the service worker and offline behaviour.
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

The user's devices and agents can read whatever is in the ledger.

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
  the form keeps what the user typed. Write it for the user (`bog-start-here`, "Rules for every change").

## The server

`handle` in `scripts/server.ts` lists the paths. What isn't obvious there:

- `/api/health` answers before the check of the host name, since a cluster's probe asks by IP address.
- `PATCH /api/ledger` and the undo need `If-Match` with the revision on screen, never a
  fresh one. The status codes are in `bog-debug`, "A save fails".
- `PUT /api/backup` replaces everything, bank connections too, without `If-Match`.
- `/mcp` and its upload addresses need no session (`bog-mcp`).

The server keeps only the ledger it used last in memory (`loaded`), whoever's it is, since a
ten-year one takes tens of megabytes. `current` reads any other again from SQLite, which
takes some 20 ms. Keep no ledger, or anything built from one, per user: with ten users that
ran out of memory in a 512 MiB container.

Code that runs on the server (bank fetches, agent tools) saves through `edit`
in `scripts/server.ts`, which validates and retries like the client. Don't call
`store.save` directly: it does neither.

To add an endpoint, put it after the session check in `handle`. Answer errors
with `reply(response, <status>, "<sentence for the user>")`, and refuse a body over a
limit with `readBody`. Test it in `tests/server.test.ts`, also without a session.

## SQLite

One file per user, made at the first sign-in: `users/<name>/ledger.sqlite` in the data folder,
which `README.md`, "Data" describes. `scripts/server.ts` names its paths, at the end. Whatever the
server writes goes there, since the rest of its container can be read-only.

| Table | Holds |
|---|---|
| `revision` | one random number, new with each save; the `ETag` comes from it |
| `ledger_sections` | one row of JSON per section in `ledgerFields` |
| `sources_history` | `sources` from before each of the last five imports, for undo |
| `files` | the original statements, gzipped, by the SHA-256 of their content |
| `banks` | Enable Banking key and sessions: **secret**, and only here and in backups |

- A save replaces `revision` only if it is still the expected one, in the same
  transaction as the sections. That check is what makes conflicts safe. Compare
  revisions only for equality. The number is random, not a count, so that an open page
  never takes a restored backup for the ledger it has.
- `updateLedger(change, files)` uploads originals before each import attempt.
  A competing import can prune them before the ledger PATCH, so a retry must
  send them again. Imports and undos keep files named in the current ledger
  or any undo copy. Undo keeps what bank feeds fetched since (`withFeeds`).
- **One process per file**: `bog-deploy` says what happened otherwise.
- A backup is a copy of the whole file. `restoreSqlite` in `scripts/ledger-store.ts` builds
  a new file from it and swaps that in. It lists the tables to copy: a new table goes there
  too, or a restore leaves it out.

## Sign-in

- `scripts/oidc.ts` asks an OpenID Connect provider who someone is. The token's
  `preferred_username` names the user's folder. `sub` can't, since Dex encodes an ID in it.
- `scripts/auth.ts` keeps sessions and agent tokens in `auth.sqlite`, as
  hashes. Both end 30 days after a sign-in, since only a sign-in tells that the account
  still exists. A session isn't renewed; an agent token works again after the next sign-in.
- The tab echoes `X-Bogwrangler-User` from the first API response. A different
  login in another tab gives 401 before a pending save can reach that ledger.
- Cookies are `HttpOnly`, `Secure` and `SameSite=Lax`, so the provider's redirect opens
  the app signed in. A GET must never change the ledger, since other sites can cause one.
- `--dev-user <name>` makes every request that user's, without a sign-in. The server
  then listens only on 127.0.0.1. `PUBLIC_URL` lets a proxy there, such as Tailscale Serve,
  pass on requests, and turns banks on.

## Offline and updates

- `src/service-worker.js` keeps a copy of the built interface. It never caches
  `/api/` or `/maps/`, so without the server the app opens but shows no payments.
- The page itself comes from the network. If that takes over 2.5 seconds, it
  opens from the copy, which can be the previous version. The copy of the version
  before is kept, so that a page still open can load its remaining parts.
- There is no service worker under `npm run dev`: `vite.config.ts` makes `dist/sw.js` at build time.

## Add a ledger field

| Step | File | Without it |
|---|---|---|
| 1. Type it, optional if old ledgers lack it | `src/core/model.ts` | |
| 2. For a new section, add it to `ledgerFields` | `scripts/ledger-store.ts` | the save answers 422 `Invalid ledger update.` |
| 3. Check its shape, and that IDs it names exist | `validateLedger` | broken data is saved and fails much later |
| 4. If a report reads a new section, add it to `fields` | `src/core/memo.ts` | totals don't change after an edit |
| 5. If it holds IDs of payments or items, handle their deletion and merging | `src/core/organize.ts`, `editedKeys` in `src/core/ledger.ts` | it points at something deleted |
| 6. If agents should see or set it | `scripts/mcp.ts`, `scripts/agent-data.ts` | `bog-mcp` |

A new meaning or shape for an existing field needs a migration instead
(`bog-deploy`, "Migrate a ledger").

## Check the result

```sh
node --import tsx --test tests/server.test.ts tests/offline.test.ts tests/core.test.ts
```

`tests/server.test.ts` has a real server on a temporary ledger, and conflicts between two
clients. Then open the preview (`bog-preview`) in two windows and edit two different payments
at the same time. Both edits must be there after a reload.
