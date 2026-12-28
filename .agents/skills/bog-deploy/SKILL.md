---
name: bog-deploy
description: Releasing bogwrangler, running it and looking after its data. Covers the image GitHub Actions publishes from a version tag, updating and rolling back, backing up, restoring and moving a ledger, one-off migrations and bulk edits, access, and what to do when the app is down or refuses a sign-in. Use when the user asks to release, deploy, update, back up, restore, move, migrate or repair, and before anything that writes to a real ledger.
---

# The live app and its data

```
phone, laptop ─ HTTPS ─► proxy or gateway ─► :8787 container (user 1000)
                                               /app/private  ledgers, sessions, agent tokens: a volume
                                               /app/maps     optional map tiles
```

There is no staging copy; `bog-preview` is where you try things out. How the container is
started is outside this repo, for example in the manifests of a cluster. Its settings are
in `README.md`, "Set up".

What needs the user's request is in `AGENTS.md`, "Agent policy". Show the plan and the
comparison, then ask again, before you migrate, restore or repair a ledger.

**Never run two servers on one `private/` folder.** Two processes once overwrote each
other's pages: a section of the ledger was corrupted and nine edits were lost. So a
deployment stops the old container before it starts the new one.

## Release and deploy

```sh
git status --short                                   # nothing unfinished
npm test && npm run build
git tag v<version> && git push origin main v<version>
gh run list --branch v<version>                      # until it succeeded: ghcr.io/dede1751/bogwrangler:<version>
```

Then put the new version where the container is defined. The app is away for a few
seconds. A save made then fails and stays in its form.

If the app runs from this checkout instead, `npm run preview -- --persistent` is the
deployment: it builds what is here, asks before it stops the running one, and starts in the
background (log: `build/persistent/server.log`). An agent gets no such question answered in
the background, so pass the answer: `echo y | npm run preview -- --persistent`. Find it
with `lsof -iTCP:8787 -sTCP:LISTEN`, and stop it with `kill <pid>`.

To roll back, set the previous version. Old code can't read a migrated ledger: after a
migration, put its backup back too.

## Back up

| Way | Copy is in |
|---|---|
| **Settings**, Backup, Download (`GET /api/backup`) | the user's downloads |
| `backup_ledger` of the `bogwrangler` MCP server | `private/users/backups/<name>-<time>.sqlite`, on the same disk as the ledger |

Check it: `sqlite3 <copy> 'PRAGMA integrity_check'` prints `ok`. A copy holds the original
statements and the bank keys, so keep it as private as the ledger.

## Restore, or move to another server

**Settings**, Backup, Restore takes a file from either row above, up to 64 MB, and replaces
the ledger of whoever is signed in. Everything saved since is gone: say what that is, and
ask. The server checks the file first, and moves the ledger it replaces to
`private/users/backups/`. This also works while the stored ledger is damaged or can't be read.

After a move, stop the old server: both would fetch from the banks. Agents need a token
from the new one. If the address changed, the user adds the new
`<PUBLIC_URL>/api/banks/callback` to their Enable Banking app.

## Edit many payments

Use the MCP tools: they save through the running server. To label all payments of one
shop, set the default on its business. Tell the user what will change, call
`backup_ledger`, make the edits, and compare `report` before and after.

## Migrate a ledger

A change to what the ledger stores comes with a script that converts the ledger once. It
stays **outside the repo**.

```ts
import { DatabaseSync } from "node:sqlite";
import { validateLedger } from "<repo>/src/core/ledger-state.ts";
import { emptyLedger } from "<repo>/src/core/model.ts";

const db = new DatabaseSync(process.argv[2]);
const sections = db.prepare("SELECT name, data FROM ledger_sections").all();
const ledger = Object.fromEntries(sections.map(({ name, data }) => [name, JSON.parse(String(data))]));
const next: Record<string, unknown> = convert(ledger);       // your change, returning a new object
validateLedger({ ...emptyLedger(), ...next });                // throws before anything is written
db.exec("BEGIN IMMEDIATE");
const save = db.prepare("INSERT INTO ledger_sections VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data = excluded.data");
for (const [name, value] of Object.entries(next)) save.run(name, JSON.stringify(value));
db.exec("UPDATE revision SET value = value + 1; COMMIT");      // open pages load it again
```

It reads the tables directly, because `openSqlite` already validates against the new
code. Put the full path of this checkout for `<repo>`, and run it from there with
`node --import tsx <script> <ledger file>`.

1. Run it on a **copy**, and compare before and after:

   | Compare | Expect |
   |---|---|
   | payments, labels, people, repayment links, transfer decisions (count each) | equal, unless they are the change |
   | keys in `annotations.transactions` that are no payment's ID | none that weren't there before |
   | `dashboard` and `dashboardOptions` | equal |
   | income and expenses per month | equal, or exactly the difference you announced |

2. Show the user the comparison and ask.
3. Nobody edits from here on. Download a backup, run the script on a copy of it, and check it.
   Deploy the new code, which can't read the old ledger, and restore the converted copy.
4. Compare again in the app. Delete the script and the working copy; keep the backup.

If a migration changes what `sources` contains, the five undo copies in
`sources_history` still have the old shape. Convert them the same way, or delete
them and tell the user that older imports can't be undone.

## Users

The sign-in provider holds users and passwords; a first sign-in creates the ledger. To
remove someone, close the account at the provider. Their sessions and agents end within
30 days, or at once if you delete their rows from `private/auth.sqlite`.

## When it is down

Start with the container's state and log. `/api/health` answers 204 to any host name.

| Symptom | Cause | Fix |
|---|---|---|
| Won't start: `Set PUBLIC_URL, ...` | a setting is missing | `README.md`, "Set up" |
| Won't start: `EACCES: permission denied` | user 1000 can't write `/app/private` | the volume's owner |
| Page says "Your ledger can't be read.", log says `Invalid ...` | the ledger doesn't fit the code: a missing migration, or a rollback after one | roll back the code, or run the migration. Don't delete the section it names |
| The same, but the log says `database disk image is malformed` or `file is not a database` | a damaged ledger | restore the latest good backup. `sqlite3 <old file> .recover` can save newer edits |
| "That sign-in didn’t work." | the provider, or this app's client there | the log has `Could not sign in` with the reason: [error messages](../bog-debug/references/error-messages.md) |
| `Host is not allowed.` | the address isn't the one in `PUBLIC_URL` | correct the setting |
| Only imports or restores fail | the proxy limits the size or time of a request | allow 64 MB |
| Banks and exchange rates fail with `ENOTFOUND` | the container's name server | the host's DNS |
