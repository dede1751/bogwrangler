<p align="center"><img src=".github/logo.svg" alt="bogwrangler" width="320"></p>

Bogwrangler is a self-hosted finance tracker. Import your bank statements, label what you spent, and see it all on a dashboard you arrange yourself.

## Does it fit you?

| | Supported |
| --- | --- |
| Statements | Revolut personal accounts, UBS and Wise (in English), Intesa Sanpaolo, PayPal (in Italian) |
| Automatic fetching | Intesa Sanpaolo, PayPal and Revolut, optional |
| Totals | in the main currencies you choose, such as EUR and USD; payments can be in any currency |
| Server | Linux on amd64, with HTTPS and an OpenID Connect provider |

Another bank needs a parser of its own. A coding agent can write one from a real statement: the steps are in [bog-imports](.agents/skills/bog-imports/SKILL.md).

## Set up

The app is one container and keeps no passwords: you sign in through an [OpenID Connect](https://openid.net/developers/how-connect-works/) provider, such as Dex. To look around first, [run the demo](#develop). A coding agent can set it up for you with [bog-setup](.agents/skills/bog-setup/SKILL.md).

Run `ghcr.io/dede1751/bogwrangler:<version>` with:

| | |
| --- | --- |
| `PUBLIC_URL` | the app's address, such as `https://bogwrangler.example.com` |
| `OIDC_ISSUER` | the provider's issuer, exactly as it writes it |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | the client you registered there, with the redirect URL `<PUBLIC_URL>/api/login/callback` |
| `/data` | a volume that user 1000 can write. It holds everything the app keeps: see [Data](#data) |
| port 8787 | plain HTTP, for a proxy that adds HTTPS |
| port 8146 | optional: `/metrics` for [Prometheus](https://prometheus.io), with the memory in use and counts of requests, bank fetches and agent calls, but no names or amounts. It has no sign-in, so keep it off the internet |

Run one copy of the container at a time: two would write to the same SQLite files. The proxy must allow requests of 64 MB for imports and backups, and a few minutes for an answer to an agent, which can wait for a bank.

Everyone the provider lets in gets a ledger of their own, named after the token's `preferred_username`. That has to be unique, never change, and use only lowercase letters, digits, dots, `-` and `_`. A sign-in lasts 30 days.

### Bank connections (optional)

Bogwrangler can fetch Intesa Sanpaolo, PayPal and Revolut payments through [Enable Banking](https://enablebanking.com), which is free for your own accounts. It does so when you or an agent use it, at most every 4 hours. Open **Settings** in the menu and follow the steps:

1. Register a production app at Enable Banking with the redirect URL shown, letting the browser generate the key.
2. Link your accounts to the app there.
3. Choose the downloaded key file, then **Connect** each bank under **Sources**. Banks ask for a new login every 180 days, and the app reminds you a week ahead.

A connection keeps the ledger current between statements. It can miss details, such as a payment's town or the exact day you paid, until the statement for those days is imported.

### Statements

Statements are the record the ledger is built from. Import them on this schedule; **Sources** shows what is due and for which days:

| Bank | When | Files |
| --- | --- | --- |
| Revolut | After each quarter | For each currency you used, the account statement as CSV **and** as PDF. Keep the CSV's file name, which holds its period. |
| Intesa Sanpaolo | After each quarter | The quarterly statement PDF (*Estratto conto trimestrale*) |
| PayPal | After each quarter | The activity CSV in Italian, with all transactions |
| UBS | At least monthly | The account CSV and the card CSV |

The CSV and PDF from Revolut complete each other: only the CSV has the day and time you paid, and only the PDF has towns, cards and original amounts. Wise CSVs and Intesa's running XLSX export can also be imported.

Files can overlap and come in any order. Where a statement covers days the bank connection already fetched, the statement wins and your labels stay. The originals stay in your ledger's database, and **Sources** lists them to download.

### Maps (optional)

The Places globe shows country borders out of the box. For forests, rivers, regional borders and names, download the map once (about 190 MB, needs `brew install pmtiles`):

```sh
npm run fetch-maps
```

The files go to `data/maps/` in this checkout. For a container, copy that folder into its volume, as `/data/maps`. The app never asks another server for map tiles, which would tell it where you spend.

## Use

- **+** imports statements. You review and categorize the new payments before saving.
- **Transactions** lets you filter and edit categories, descriptions, people, trips, and whether a payment repeats monthly or yearly. **Link a transfer, repayment or refund** suggests matches by amount, person, date, and who has paid you back at that place before. One incoming payment can pay back several purchases, such as work expenses: pick them one after another. A repayment of shared trip costs can link to the whole trip. A linked payment opens from the one it is linked to.
- Pick **Internal transfers** in the category filter to review transfer matches. Confident pairs merge on their own; open one to **Separate** it, or to **Unlink** one you linked. **Always transfers** there holds rules for payments whose other side your statements leave out, such as a bank paying for PayPal purchases.
- **Organize** holds trips, categories, people, businesses and places. Give a person or business default categories, give a place the shortened spellings statements print, and use a business's **Place** setting for tolls, head-office addresses and online bookings.
- **Dashboard** reports on a period, source and main currency. The switches in its **Summary** choose how yearly bills and repayments count. **Edit layout**, in the menu, adds, moves and resizes cards and sets their default views. Desktop and phone layouts are saved separately.
- **Sources** lists each bank with its statements, and can undo the last import.
- **Settings** holds your main currencies, the ones every amount can be shown in. Choose them once: each one adds its exchange rates for your whole history to the ledger.
- **Hide amounts**, in the menu, is for showing the app to someone.

## Agents (MCP)

The server has an [MCP](https://modelcontextprotocol.io) endpoint at `/mcp`, so an agent can answer questions about your ledger and do most of what the app does, except connect a bank and arrange the dashboard. Under **Settings**, **Agent access**, choose **Connect** beside Claude Code, Codex or OpenCode, and run the command it shows in a terminal. Other clients take the address and header in it.

The command holds a token that gives full access to your ledger, and is shown once. Each agent has its own token. All of them stop working 30 days after your last sign-in, and work again once you sign in.

What an agent reads goes to the company that runs its model. Edits apply at once, and only imports can be undone, so agents are told to make a backup before large changes. It stays on the server.

## Data

Your ledger stays on your server, and there is no telemetry. When payments are added or the main currencies change, the app asks [Frankfurter](https://frankfurter.dev) for exchange rates. This tells it your currencies and since when you use them, but no amounts. A bank connection talks to Enable Banking, and signing in to your provider. Nothing else is contacted while the app runs.

Everything is in one folder: `/data` in the container, and `data/` in a checkout. `DATA_DIR` changes that.

| | | If it is lost |
| --- | --- | --- |
| `users/<name>/ledger.sqlite` | a user's ledger, with the statements they imported | restore a backup |
| `users/<name>/backups/` | copies made before a restore, or by an agent | |
| `auth.sqlite` | hashes of the sessions and agent tokens | sign in and connect the agents again |
| `maps/` | the optional map | download it again |

The app writes nowhere else, so its container can have a read-only root file system. The installed app needs the server to load or save the ledger.

### Back up and restore

Under **Settings**, **Backup**:

- **Download** gives you the whole ledger as an SQLite file: payments, labels, statement files, import history and bank connections. Keep it private, since it contains the Enable Banking key and bank sessions.
- **Restore** replaces your ledger with such a file, on this server or another one. A copy of the replaced ledger stays in `backups/`, on the same disk.

Two servers with the same bank connections both fetch from the bank, which limits the requests per day. After moving to another server, stop the old one.

### Update

Back up, then run the newer image. If the app then says that your ledger can't be read, and its log says `Invalid ...`, the update changed how ledgers are stored: go back to the previous image, and ask for the migration. An app installed on your phone may show the old version once; close and reopen it.

## Develop

Use Node 24:

```sh
npm ci
npm run lint
npm test
npm run build
```

To try the app on a year of invented payments, open [localhost:8789](http://localhost:8789) after:

```sh
npm run preview -- --demo
```

Your edits there are gone at the next start. To keep a ledger, run the app without a sign-in, as one fixed user:

```sh
npm start -- --dev-user demo
```

It serves the build and the API at [localhost:8787](http://localhost:8787), with the ledger of that name in `data/users/`. Only this computer can reach it, and it fetches nothing from banks. Run `npm run dev` next to it for frontend work.

Once you have a ledger there, `npm run preview` runs a change on a copy of it, on the demo's port.

To use the app without a provider, on a computer with [Tailscale](https://tailscale.com), run it on the ledger itself:

```sh
npm run preview -- --persistent
```

It runs in the background at port 8787 until the computer restarts, and at the computer's tailnet address over HTTPS, with bank connections and agents. There is no sign-in: every device in your tailnet can read and change the ledger, so never open that address to the internet with Tailscale Funnel. Run it again to update it.

To check the parsers on real files, put them in `data/statements/` and run `npm run check:statements` (or pass other folders after `--`). It reports parse errors, balance mismatches and merge problems.

### Contribute

Every change is a pull request to `main`. [bog-contribute](.agents/skills/bog-contribute/SKILL.md) says how to write one, and which checks it must pass. A visible change needs screenshots. This repository is public, so never show real statements or payments, in a screenshot either.

[AGENTS.md](AGENTS.md) has the rules for changes, and [.agents/STYLE.md](.agents/STYLE.md) the code style. How each part of the app works is in `.agents/skills/`, starting with [bog-start-here](.agents/skills/bog-start-here/SKILL.md). They are written for coding agents, and useful without one.

### Release

A version tag on `main` builds the image, runs the tests in it, and publishes it:

```sh
git tag v0.1.0 origin/main
git push origin v0.1.0        # ghcr.io/dede1751/bogwrangler:0.1.0, for linux/amd64
```

## License

[MIT](LICENSE)
