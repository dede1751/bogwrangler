<p align="center"><img src=".github/logo.svg" alt="bogwrangler" width="320"></p>

Bogwrangler is a self-hosted finance tracker. Import your bank statements, label what you spent, and see it all on a dashboard you arrange yourself.

## Does it fit you?

| | Supported |
| --- | --- |
| Statements | Revolut and UBS (in English), Intesa Sanpaolo, PayPal (in Italian), Wise |
| Automatic fetching | Intesa Sanpaolo, PayPal and Revolut, optional |
| Totals | in CHF or EUR; payments can be in any currency |
| Computer | macOS or Linux, or Windows with WSL 2 |

Another bank needs a parser of its own. A coding agent can write one from a real statement: the steps are in [bog-imports](.agents/skills/bog-imports/SKILL.md).

## Set up

**With a coding agent**, such as Claude Code: clone the repository, open the agent in its folder, and ask it to set up bogwrangler for you. It follows [bog-setup](.agents/skills/bog-setup/SKILL.md), and leaves your password to you.

**By hand**, you need [Docker](https://docs.docker.com/get-started/get-docker/) with Compose, and [Node 24](https://nodejs.org) to create users:

```sh
git clone https://github.com/dede1751/bogwrangler.git
cd bogwrangler
npm ci
mkdir -p private maps
cp .env.example .env
npm run add-user
```

Create the two folders before the first start, or Docker creates them as root and the app can't save. On Linux the app runs as user 1000: if `id -u` prints another number, also run `sudo chown 1000 private`.

The last command prints a `name:hash` entry. Put it in `BOGWRANGLER_USERS` in `.env`, with commas between users. Keep `.env` private: the hashes also sign the session cookies. Then start the app:

```sh
docker compose up -d --build
```

Open [localhost:8787](http://localhost:8787) and sign in. Each user has their own ledger, shared by every device they sign in on. A session lasts 90 days and renews while you use it. Changing a password signs that user out everywhere.

The session cookie only travels over HTTPS or, except in Safari, to localhost. To use the app from your phone over Tailscale, set `BOGWRANGLER_HOST` to your tailnet hostname and point Tailscale Serve at `http://127.0.0.1:8787`. `BOGWRANGLER_INSECURE_COOKIE=1` allows plain HTTP; use it only on this machine.

### Bank connections (optional)

Bogwrangler can fetch Intesa Sanpaolo, PayPal and Revolut payments twice a day through [Enable Banking](https://enablebanking.com), which is free for your own accounts. Banks only return to an HTTPS address, so set `BOGWRANGLER_HOST` first. Then open **Sources**, choose **Enable Banking** and follow its steps:

1. Register a production app at Enable Banking with the redirect URL shown, letting the browser generate the key.
2. Link your accounts to the app there.
3. Choose the downloaded key file, then **Connect** each bank. Banks ask for a new login every 180 days, and the app reminds you a week ahead.

A connection keeps the ledger current between statements. It can miss details, such as a payment's town or the exact day you paid, until the statement for those days is imported.

### Statements

Statements are the record the ledger is built from. Import them on this schedule; **Sources** shows what is due and for which days:

| Bank | When | Files |
| --- | --- | --- |
| Revolut | After each quarter | For each currency you used, the account statement as CSV **and** as PDF. Keep the CSV's file name, which holds its period. |
| Intesa Sanpaolo | After each quarter | The quarterly statement PDF (*Estratto conto trimestrale*) |
| PayPal | After each quarter | The activity CSV in Italian, with all transactions |
| UBS | At least monthly | The account CSV and the card CSV |

The CSV and PDF from Revolut complete each other: only the CSV has the day and time you paid, and only the PDF has towns, cards and original amounts. Wise CSVs and Intesa's running XLSX export can also be imported. Without a bank connection, import as often as you like.

Files can overlap and come in any order. Where a statement covers days the bank connection already fetched, the statement wins and your labels stay. A newer export that lists everything an older one did replaces it. The app names each file after its bank, kind and period, such as `UBS card 2026-09-01 to 2026-09-30.csv`, and keeps the original in your ledger's database. **Sources** lists them under each bank to download.

### Maps (optional)

The Places globe shows country borders out of the box. For relief, rivers and land cover, download the map once (about 470 MB, needs `brew install pmtiles`):

```sh
npm run fetch-maps
```

The files go to `maps/`. Every area is fetched at the same detail, so the download doesn't give away where you are, and the app never asks another server for map tiles.

## Use

- **+** imports statements. Each import adds new movements and fills in details earlier files lacked, and you review and categorize them before saving.
- **Transactions** lets you filter and edit categories, descriptions, people, trips, and whether a payment repeats monthly or yearly. **Link a transfer, repayment or refund** suggests matches by amount, person, date, and who has paid you back at that place before. One incoming payment can pay back several purchases, such as work expenses: pick them one after another. A repayment of shared trip costs can link to the whole trip.
- Pick **Internal transfers** in the category filter to review transfer matches. Confident pairs merge on their own; **Separate** undoes one, and **Unlink** one you linked. **Always transfers** there holds rules for payments whose other side your statements leave out, such as a bank paying for PayPal purchases.
- **Organize** holds trips, categories, people, businesses and places. Give a person or business default categories, give a place the shortened spellings statements print, and use a business's **Place** setting for tolls, head-office addresses and online bookings.
- **Dashboard** reports on a period, source and currency (CHF or EUR). **Edit layout** adds, moves and resizes cards and sets their default views. Desktop and phone layouts are saved separately.
- The eye button hides amounts, handy when showing the app to someone. Each browser remembers it.
- The menu has **Sources**, **Export ledger** and **Sign out**.

## Agents (MCP)

The server has an [MCP](https://modelcontextprotocol.io) endpoint at `/mcp`, so an agent can answer questions about your ledger and do most of what the app does: search and label payments, link repayments and transfers, organize people, businesses and trips, import statements, and run reports or read-only SQL. It runs in the same container and needs no setup besides a token. For Claude Code, with your username in place of `alice`:

```sh
claude mcp add --transport http --scope user bogwrangler http://localhost:8787/mcp --header "Authorization: Bearer $(docker compose exec -T bogwrangler node build/server.mjs agent-token alice)"
```

Other clients take the same address and header. The token gives full access to that user's ledger, so keep it as private as the password. It stays the same until you replace the user's entry in `.env` with a new one from `npm run add-user`, which also signs that user out everywhere; the same password will do.

What an agent reads goes to the company that runs its model. Edits apply at once, and only imports can be undone, so agents are told to make a backup before large changes. Backups go to `private/users/backups/`; see [Back up and restore](#back-up-and-restore). Connecting a bank and arranging the dashboard stay in the app.

## Data

Your ledger stays on your machine, and there is no telemetry. For payments in another currency, the app asks [Frankfurter](https://frankfurter.dev) for exchange rates, which tells it currencies and dates but no amounts. A bank connection talks to Enable Banking. A public DNS server, set in `compose.yaml`, looks up their addresses. Nothing else is contacted while the app runs.

Each user's ledger is `private/users/<name>.sqlite`. It also holds your original statement files. **Export ledger** (or `GET /api/export`) gives you readable JSON with your labels and links. The installed app caches its interface but needs the server to load or save the ledger.

### Back up and restore

Copy the ledger with SQLite's own backup command, which only reads it, then check the copy. It should answer `ok`:

```sh
sqlite3 private/users/alice.sqlite ".backup 'alice-backup.sqlite'"
sqlite3 alice-backup.sqlite "PRAGMA integrity_check"
```

Keep the copies private: they contain the Enable Banking key and bank sessions if you connected a bank. Restoring one drops everything saved since. Stop the container first, and never change a ledger file while the container runs, as that can corrupt it.

```sh
docker compose stop
cp alice-backup.sqlite private/users/alice.sqlite
docker compose start
```

### Update

```sh
git pull
docker compose up -d --build
```

The build runs the tests, and the app is down for a few seconds. Back up first. If the app doesn't start again and its log says `Invalid ...`, the update changed how ledgers are stored: go back with `git checkout <previous commit>` and `docker compose up -d --build`, and ask for the migration. An app installed on your phone may show the old version once; close and reopen it.

## Develop

Use Node 24:

```sh
npm ci
npm test
npm run build
```

`npm start` serves the build and the API, reading `.env` and the ledgers in `private/`, so stop the container before using it here. Run `npm run dev` next to it for frontend work.

To look at a change without touching your ledger, run a copy on made-up data. The first argument is any folder outside this one:

```sh
sh .agents/skills/bog-preview/scripts/preview.sh ../bogwrangler-preview
```

Then open [localhost:8789](http://localhost:8789) and sign in as `demo`; the password is in [demo-ledger.ts](.agents/skills/bog-preview/scripts/demo-ledger.ts). Run it again after a change.

To check the parsers on real files, put them in `statements/` and run `npm run check:statements` (or pass other folders after `--`). It reports parse errors, balance mismatches and merge problems.

### Working with agents

[AGENTS.md](AGENTS.md) holds the rules for coding agents, and `.agents/skills/` what they need to know about each part of the app, from the import rules to how reports add up. They are also the place to look things up yourself: start with [bog-start-here](.agents/skills/bog-start-here/SKILL.md).

### Before you commit

- **Checks**: `npm test` and `npm run build` pass, and so does `npm run check:skills` after a change to `.agents/skills`, `AGENTS.md` or this file.
- **Looks**: anything visible was checked at desktop and phone width. For the dashboard layout, drag and resize cards of unequal height, also while scrolled down.
- **Totals**: if existing totals or labels change, the commit message says which and why.
- **Data**: a change to what the ledger stores was migrated and tried on a copy first.
- **Private**: no statements, ledgers, names or amounts are in the commit.

## License

[MIT](LICENSE)
