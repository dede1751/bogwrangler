---
name: bog-setup
description: Use to install bogwrangler for a new user ("does it work with my bank", "I just cloned this, what now"), or when a first start, sign-in or import fails.
---

# Set up a new installation

`README.md`, "Set up", has what the container needs. This adds who does each step and what
goes wrong. Never ask for the user's password.

## 1. Check that it fits

Ask which banks and currencies they use before installing anything, and compare with
`README.md`, "Does it fit you?" and "Statements".

- The export's language counts, not the app's: the user can switch it before exporting.
- Another bank or language needs a parser and one real file: `bog-imports`, "Add a format".
- Totals are in the main currencies, EUR at first. The user sets them under **Settings**, best before the first import.
- For a processor other than amd64, `docker build` this repo there.

To try it first on invented payments, run `npm ci && npm run preview -- --demo`. It needs only Node 24.

## 2. Install

| Step | Who |
|---|---|
| choose the address, and point its DNS name and HTTPS proxy at the container | user |
| register a client at the sign-in provider: authorization code flow, scopes `openid` and `profile`, redirect URL `<PUBLIC_URL>/api/login/callback` | user |
| write the container's definition, with the secret from wherever the user keeps secrets | you |
| start it; the log says `bogwrangler running at ...` | you |
| open the address and sign in | user |

If it doesn't start or refuses the sign-in: `bog-deploy`, "When it is down".

To connect an agent, the user follows `README.md`, "Agents (MCP)", and restarts the client.

## 3. The first import

1. **One bank first, one or two files.** The user exports them unchanged
   (`README.md`, "Statements") and imports them with **+**. You can also do it with
   `start_import`, `review_import` and `save_import`.
2. A parser that stops on `Unknown columns` or an unread line has met something its
   author's files never had. That is expected with a second user: fix the
   parser (`bog-imports`).
3. Compare the account's balance on the dashboard with the bank's. Sources lists
   problems under "Needs a look".
4. Then import the rest of the history, bank by bank, in any order.

A new ledger has categories and nothing else: no shops, people, places or rules.
Label in this order, since each step saves work in the next:

| Order | What | Where |
|---|---|---|
| 1 | transfers between own accounts, or they count as spending | Transactions, filter Internal transfers |
| 2 | the shops and people that appear most, each with a default category | Organize, or `save_business` and `save_person` |
| 3 | rent, bills and subscriptions: monthly or yearly | "Repeats" in the payment, or in the default |
| 4 | what is left, by hand | Transactions, filter Uncategorized |
| 5 | towns, if the user wants the map | Organize, Places |

Propose the defaults and let the user correct them.

Bank connections can wait (`README.md`, "Bank connections"). `names` in `scripts/banks.ts`
holds the country of each bank: Intesa and PayPal are set to Italy, Revolut to Lithuania.
There is no automatic backup: say so.
