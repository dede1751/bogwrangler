---
name: bog-setup
description: First-time setup of bogwrangler for a new user, from a fresh clone to a labelled ledger. Covers whether it fits the user's banks, languages, currencies and computer, trying it on made-up data, installing Docker and Node, creating the user and .env, the first start on macOS and Linux, connecting an agent, the first import and the order to label in, phone access, and what leaves the machine. Use when there is no .env or private/ folder yet, when someone asks "how do I install this", "does it work with my bank" or "I just cloned this, what now", and when a first start or first import fails.
---

# Set up a new installation

`README.md` has the commands for people. This is the same path for an agent, with
who does each step and what goes wrong. Run the commands yourself, except the steps
marked **user**.

Never ask for the user's password, and never print `.env` or a token. The user
types secrets in their own terminal.

## 1. Check that it fits

Ask which banks and currencies they use before installing anything.

| | Works today | Otherwise |
|---|---|---|
| Revolut | personal account, statements in English, CSV and PDF | switch the app or site to English before exporting |
| Intesa Sanpaolo | quarterly PDF, and the XLSX of recent movements | |
| PayPal | activity CSV **in Italian**, all transactions | set PayPal to Italian for the export, or add the other language's headers to the parser |
| UBS | account CSV and card CSV, in English | switch e-banking to English before exporting |
| Wise | balance CSV, one per currency, in English | |
| another bank or format | no | a parser has to be written: `bog-imports`, "Add a format". Needs one real file |
| totals in CHF or EUR | yes; payments can be in any currency | another reporting currency is a code change: `reportingCurrencies` in `src/core/fx.ts`, and `currency` in `scripts/mcp.ts` |
| fetching payments by itself | Intesa, PayPal and Revolut, needs an HTTPS address | `bog-banks`. Start with statements |
| computer | macOS or Linux; on Windows inside WSL 2 | |

Say plainly what doesn't fit, and how much work it would be.

## 2. Try it on made-up data (optional)

Needs only Node 24, no Docker and no `.env`. See `bog-preview`:

```sh
npm ci
sh .agents/skills/bog-preview/scripts/preview.sh ../bogwrangler-preview
```

## 3. Install

```sh
node --version             # v24 or newer
docker compose version     # any v2, and `docker info` must answer
```

If something is missing, tell the user what to install and let them choose: Docker
Desktop, OrbStack or Colima on a Mac, Docker Engine on Linux.

| Step | Who | Command |
|---|---|---|
| packages | you | `npm ci` |
| folders | you | `mkdir -p private maps`. Before the first start: Docker creates missing ones as root, and the app then can't write its ledger |
| on Linux only | you | `id -u` should print 1000, the user the container runs as. If not: `sudo chown 1000 private` |
| settings file | you | `cp -n .env.example .env && chmod 600 .env`. `BOGWRANGLER_HOST` stays empty until there is an HTTPS address |
| the login | **user** | runs `npm run add-user` in their own terminal and puts the line it prints after `BOGWRANGLER_USERS=` in `.env` |
| start | you | `docker compose up -d --build`. The first build takes a few minutes and runs all tests |
| check | you | `docker compose ps` says `healthy` after about 30 s |
| sign in | **user** | `http://localhost:8787`. Safari refuses the cookie on localhost: use another browser, or an HTTPS address |

A start that fails: `docker compose logs --tail 50 bogwrangler`, then `bog-deploy`, "When it is down".

| Log or message | Cause here |
|---|---|
| `Run npm run add-user and put the result in .env` | `BOGWRANGLER_USERS` is empty |
| `unable to open database file` or `EACCES` | `private/` belongs to root: the Linux step above |
| `npm ci` in the build can't reach the registry | Colima's name server: `bog-deploy`, "The lockfile trap" |

## 4. Connect the agent

The command is in `README.md`, "Agents (MCP)". It reads the token inside the
command, so nobody has to see it. Tell the user first that what an agent reads of
the ledger goes to the company that runs its model. A client lists new tools
only after a restart; `overview` then answers with an empty ledger.

## 5. The first import

1. **One bank first, one or two files.** The user exports them unchanged
   (`README.md`, "Statements") and imports them with **+**, or you do it with
   `start_import`, `review_import` and `save_import`.
2. A parser that stops on `Unknown columns` or an unread line has met something its
   author's files never had. That is expected with a second user. Fix the
   parser (`bog-imports`); never make it skip the row.
3. Compare the account's balance on the dashboard with the bank's. Sources lists
   problems under "Needs a look".
4. Then import the rest of the history, bank by bank, in any order.

A new ledger has categories and nothing else: no shops, people, places or rules.
Label in this order, since each step saves work in the next:

| Order | What | Where |
|---|---|---|
| 1 | transfers between own accounts, or they count as spending | category filter, Internal transfers |
| 2 | the shops and people that appear most, each with a default category | Organize, or `save_business` and `save_person` |
| 3 | rent, bills and subscriptions: monthly or yearly | "Repeats" in the payment, or in the default |
| 4 | what is left, by hand | Transactions, filter Uncategorized |
| 5 | towns, if the user wants the map | Organize, Places |

Propose the defaults and let the user correct them; they know what a shop is to
them. Call `backup_ledger` before more than about 20 changes.

## 6. Later, if wanted

- **Phone**: `bog-deploy`, "Users, access and maps". Never open port 8787 to the
  internet or the home network; Tailscale Serve gives HTTPS to the user's devices only.
- **Bank connections**: each user registers their own Enable Banking app
  (`README.md`, "Bank connections"). `names` in `scripts/banks.ts` holds the country of
  each bank: Intesa and PayPal are set to Italy, Revolut to Lithuania.
- **Backups**: `README.md`, "Back up and restore". There is no automatic one.

## What leaves the machine

| To | What | When |
|---|---|---|
| `api.frankfurter.dev` | currencies and a date range, no amounts | payments in another currency |
| Enable Banking and the bank | what a connection needs | only once connected |
| Google's DNS (`compose.yaml`) | the names of the hosts above | the container looks one up |
| Protomaps, Mapterhorn, GitHub | a download of the whole map | `npm run fetch-maps` |
| the agent's model provider | whatever the agent reads | while an agent works on it |

There is no telemetry.

## Changing the code

`AGENTS.md` applies to every installation. Lists of the user's shops, people and
towns belong in the ledger, never in code. This repository is public: before
pushing anywhere or sending a parser upstream, check that tests and commits hold
invented data only.

## Answer with

1. What runs now, at which address, and how the user signs in.
2. Which of their banks work, and which need a parser.
3. The next step that is theirs.
