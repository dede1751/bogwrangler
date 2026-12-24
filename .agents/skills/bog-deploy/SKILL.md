---
name: bog-deploy
description: Running the live bogwrangler and looking after its data. Covers building and restarting the Docker container on Colima, checking a deploy, rolling back, backing up and restoring a ledger, one-off ledger migrations and bulk edits, users, passwords and agent tokens, HTTPS through Tailscale, and map tiles. Includes what to do when the container is down, restarts in a loop, or its image build can't reach the npm registry. Use when the user asks to deploy, update, restart, back up, restore, migrate or repair, and before anything that writes to a real ledger.
---

# The live app and its data

```
phone, laptop ─ HTTPS ─► Tailscale Serve ─► 127.0.0.1:8787 ─► container "bogwrangler" (Colima)
                                                                /app/private ◄─ ./private  (ledgers)
                                                                /app/maps    ◄─ ./maps     (read-only)
```

The user works with this every day. There is no staging copy; `bog-preview` is where
you try things out.

## What needs the user's request

| Action | You may |
|---|---|
| Read logs, `docker compose ps`, a ledger with `?mode=ro`, or through the MCP tools | do it |
| Back up a ledger | do it, before anything below |
| Build, deploy, restart, roll back | do it when the user asks for a deploy; a request to change the code isn't one |
| Edit payments, labels or items | do what the request says; ask before going further |
| Migrate, restore or repair a ledger | show the plan and the comparison, then ask |
| Print `.env`, the `banks` table or a token; copy a ledger into the repo or an image | **never** |
| Write a ledger from this machine while the container runs, or `npm start` here | **never** |

The last row destroyed data once. SQLite's locks don't work across the bind
mount, so the two processes overwrote each other's pages: one section of the
ledger was corrupted and nine edits the user made in the meantime were lost.

## Deploy

```sh
git status --short                                         # everything here ships, other sessions' work too
docker tag bogwrangler-bogwrangler:latest bogwrangler-bogwrangler:previous   # to go back to
docker compose up -d --build                               # runs npm test and npm run build inside
docker compose ps                                          # STATUS: Up ... (healthy), after about 30 s
docker compose logs --tail 20 bogwrangler                  # bogwrangler running at http://0.0.0.0:8787, ...
```

- If a test fails, the image isn't built and the old container keeps running.
- The app is away for a few seconds. The ledger isn't touched, and an open page
  repeats a save that got no answer.
- `docker compose restart` starts the **old** image again. Only `up -d --build` deploys.
- Look at `http://localhost:8787` afterwards, or ask the user to. An open page
  runs the old version until it is reloaded.

**The lockfile trap.** After a change to `package-lock.json`, `npm ci` runs again in
the build, and Colima's name server can fail to find the registry. Give the
build its address:

```sh
docker build --add-host registry.npmjs.org:$(dig +short A registry.npmjs.org | grep -m1 '^[0-9]') -t bogwrangler-bogwrangler . && docker compose up -d
```

To roll back:

```sh
docker tag bogwrangler-bogwrangler:previous bogwrangler-bogwrangler:latest && docker compose up -d --no-build
```

Old code can't read a migrated ledger. After a migration, restore its backup too.

## Back up

| Way | Command | Copy is in |
|---|---|---|
| through the server | `backup_ledger` of the `bogwrangler` MCP server | `private/users/backups/<name>-<time>.sqlite` |
| from this machine; reads only | `sqlite3 "file:private/users/<name>.sqlite?mode=ro" ".backup '<file>'"` | `<file>`, outside the repo |

Check it: `sqlite3 <copy> 'PRAGMA integrity_check'` prints `ok`. A copy holds
the original statements and the bank keys, so keep it as private as the ledger.

## Restore

This discards everything saved since the backup. Say what that is, and ask.

```sh
docker compose stop bogwrangler
mv private/users/<name>.sqlite private/users/backups/<name>-replaced.sqlite
cp private/users/backups/<copy>.sqlite private/users/<name>.sqlite
docker compose start bogwrangler
docker compose ps                  # healthy: the ledger passed validateLedger
```

If a `<name>.sqlite-journal` lies beside the old file, move it away together with it.
SQLite would otherwise play it into the restored one.

## Edit many payments

Use the MCP tools: they save through the running server. To label all payments
of one shop, set the default on its business instead of labelling each. Tell the
user what will change, call `backup_ledger`, make the edits, and compare
`report` before and after. Only an import can be undone.

## Migrate a ledger

A change to what the ledger stores comes with a script that converts the one
ledger there is. The app never reads two shapes. The script stays **outside the repo**.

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
code. Put the full path of this checkout for `<repo>`, and run it from there with `node --import tsx <script> <ledger file>`.

1. Run it on a **copy**, and compare before and after:

   | Compare | Expect |
   |---|---|
   | payments, labels, people, repayment links, transfer decisions (count each) | equal, unless they are the change |
   | keys in `annotations.transactions` that are no payment's ID | none that weren't there before |
   | `dashboard` and `dashboardOptions` | equal |
   | income and expenses per month | equal, or exactly the difference you announced |

2. Show the user the comparison and ask.
3. `docker compose stop bogwrangler`, back up, run the script on the real file,
   `PRAGMA integrity_check`, then deploy the new code.
4. Compare again in the app. Delete the script and the working copy; keep the backup.

If a migration changes what `sources` contains, the five undo copies in
`sources_history` still have the old shape. Convert them the same way, or delete
them and tell the user that older imports can't be undone.

## Users, access and maps

| The user wants | Do |
|---|---|
| a new user or password | They run `npm run add-user`, type the password themselves, and put the printed entry into `BOGWRANGLER_USERS` in `.env`. Then `docker compose up -d`. A new password signs out all their devices and replaces their agent token |
| an agent token | `docker compose exec -T bogwrangler node build/server.mjs agent-token <name>`, directly inside the client's command (`README.md`, "Agents (MCP)"). It opens the whole ledger, so don't print it |
| access from the phone | `BOGWRANGLER_HOST` in `.env` is the tailnet name, and Tailscale Serve points to `http://127.0.0.1:8787`. Bank logins need this address too |
| the detailed map | `brew install pmtiles`, then `npm run fetch-maps` (about 470 MB into `maps/`) |

## When it is down

Start with `docker compose ps` and `docker compose logs --tail 50 bogwrangler`.

| Symptom | Cause | Fix |
|---|---|---|
| `Cannot connect to the Docker daemon` | Colima isn't running | `colima status`; ask before `colima start` |
| Restarting, log says `Invalid user entry for "..."` or `No users.` | `BOGWRANGLER_USERS` in `.env` | the user corrects it |
| Restarting, log says `Invalid ...` from `validateLedger` | the ledger doesn't fit the code: a missing migration, or a rollback after one | roll back the code, or run the migration. Don't delete the section it names |
| Restarting, log says `database disk image is malformed` | a damaged file | stop, copy the file, then restore the latest good backup. `sqlite3 <copy> .recover` can save newer edits |
| `Cannot find module` in the image build | a server file missing in `.dockerignore` | add `!scripts/<file>.ts` |
| Healthy here, unreachable from the phone | Tailscale off on either side, or another host name | `tailscale serve status`; compare with `BOGWRANGLER_HOST` |
| `Host is not allowed.` | the address isn't `BOGWRANGLER_HOST` | as above |
| Banks and exchange rates fail with `ENOTFOUND` | the container's name server | `compose.yaml` sets public ones, since Colima's fails for sites without IPv6. Check that `dns` is still there |
| No map, only borders | `maps/` is empty | see the table above |

Colima shares the home folder with the container, but not `/private/tmp`. Bring a
file in with `docker compose cp <file> bogwrangler:/tmp/`.

## Answer with

1. What was deployed or changed, and that the container is healthy.
2. Where the backup or the previous image is, and the command to go back.
3. What the user should look at, and on which device.
