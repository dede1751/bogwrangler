---
name: bog-banks
description: Bogwrangler's bank connections through Enable Banking, for Intesa, PayPal and Revolut. Covers setting up the app key and logging in, when and how far back the server fetches, retries, rate limits and ended logins, how a feed's rows become payments, what each bank's feed leaves out, every connection error with its fix, adding a bank, and testing with invented rows instead of calling a bank. Use when a connection fails, stops, or asks for a login ("The bank allows no more fetches for now", "None of your accounts is linked"), when a fetched payment is wrong, doubled or missing, or when the user wants another bank or more frequent updates.
---

# Bank connections

A connection fills the days between the last statement and today. **Statements
stay the record**: when one covers a day, it replaces what the connection said
about it (`bog-imports`, "Merging"). So a small inaccuracy in a feed is
acceptable; a feed that changes payments a statement already has isn't.

| File | What it does |
|---|---|
| `scripts/banks.ts` | requests to Enable Banking, login, schedule, stored state |
| `src/sources/enablebanking.ts` | `addFeed`: one fetch's rows to observations, with one reader per bank in `readers` |
| `src/core/banks.ts` | the types that the browser and the server share |
| `src/ui/sources.ts` | setup steps, status and buttons on the Sources page |

The key, sessions and pending logins are in the SQLite table `banks`. They never
enter the ledger, its API, the export or the agent tools. A database **backup
does contain them**. Never print that table.

## Setting up and logging in

What the user does, once, following the steps on the Sources page:
1. Register a production app at Enable Banking with the redirect URL
   `https://<BOGWRANGLER_HOST>/api/banks/callback`, and link their bank accounts to it.
2. Choose the key file it downloads. The file is named after the app's ID, which
   is why it must keep its name.
3. Press Connect for a bank and log in there. This is valid for 180 days. Sources
   offers a new login 21 days before the end, and every page reminds at 7.

What happens at a login:

```
connect  ─ /auth ─► the bank's address, with a random state valid once, for 30 minutes
bank     ─ redirect ─► /api/banks/callback     needs no session: a strict cookie isn't sent from another site
app      ─ POST ─► /api/banks/finish ─ /sessions ─► stores the session, starts the first fetch at once
```

The first fetch must start at once: Revolut gives full access for only five
minutes after the login. Registering the app can't be automated: linking
accounts has no documented interface, and Enable Banking's terms restrict it.

## When it fetches

| Event | What the server does | In `scripts/banks.ts` |
|---|---|---|
| every 5 minutes | looks for banks whose next attempt is due | `tick` |
| first fetch after a login | asks for all the bank offers (`strategy: "longest"`) | `fetchFeed` |
| later fetches | ask for the last 14 days, since payments book late | `fetchFeed` |
| before each fetch | stores "try again in 6 hours", so a crash can't use up the day's allowance | `run` |
| success | next one in 11.5 to 12.5 hours | `run` |
| failure | next one in 6 hours | `run` |
| rate limit | in 6, 12, then 24 hours | `run` |
| ended login (`endedCodes`) | none until the user logs in again | `run` |
| the user presses Refresh | fetches now, and sends the browser's name | `refresh` |

EU rules allow a bank to refuse more than four fetches a day that the user
didn't ask for. The browser's name in `Psu-User-Agent` marks one that the user
asked for. **Never send it for a scheduled fetch**, and don't shorten the
schedule: two fetches a day leave room for retries.

## How a row becomes a payment

- Only booked rows (`status: "BOOK"`) are read. A pending row can still change.
- There is one document per account, `<format>:<account>`, that grows. A row's
  `entry_reference` is its position in it, so fetching a row again updates it
  under the ID it already has.
- If a statement already lists the movement, the row goes under the statement's
  entry ID: directly when `identities` gives the same one, else through `matchFeed`.
- A balance is stored as **yesterday's** close, because the bank reports it as of
  now: `addFeed` takes off what moved today, and pending payments if the bank
  gives only the available balance.

What the feeds contain, compared with statements in December 2026:

| | Intesa | PayPal | Revolut |
|---|---|---|---|
| History at login | about 90 days | about 2 years | not known for an old account |
| Matches a statement by | the same entry ID | transaction code | account, amount, date and shop |
| Leaves out | text after 140 characters | top-ups, conversions, description, time | running balance, the currency of a rate |
| So watch for | a name cut in half | a date one day off after midnight | the ID, which is made from the bank's reference |

**The PayPal trap.** Its feed has the purchase but not the top-up that paid for
it. The bank's statement has the same money going to PayPal. Both would count
as spending. A transfer rule in the ledger marks the bank's side
(`bog-reports`, "Internal transfers"); don't work around it in the reader.

Not seen yet in real rows: a Revolut exchange, a PayPal purchase in another
currency, a pending payment that later books, and whether references survive a new
login. If you meet one, compare it with the statement and add it to the table above.

## When a connection fails

Look at the error per bank on the Sources page, or `bank_connections` in
`list_sources` of the `bogwrangler` MCP server. Causes outside Enable Banking are
in `docker compose logs bogwrangler`.

| Message | Cause | Fix |
|---|---|---|
| `Set up Enable Banking first.` | no key stored, or no `BOGWRANGLER_HOST` | the user chooses the key file; check the HTTPS address |
| `Keep the key file's name, which is the app's ID.` | renamed download | the user downloads it again, or renames it back |
| `That file is not an Enable Banking key.` | another file | |
| `The redirect URL is missing from your Enable Banking app.` | the callback was removed there, or the host changed | the user adds `https://<BOGWRANGLER_HOST>/api/banks/callback` |
| `This server has no HTTPS address yet.` | `BOGWRANGLER_HOST` is empty | `bog-deploy`, "Users, access and maps" |
| `That app is for the sandbox. Register one for production.` | wrong kind of app | the user registers a new one |
| `Add ... to the app's redirect URLs, then choose the file again.` | the callback isn't registered, or the host changed | the user adds the address shown |
| `The app is not active yet. ...`, `No accounts are linked to your Enable Banking app yet.` | no account linked | the user links one at Enable Banking |
| `None of your ... accounts is linked to the app. ...` | logged in, but this bank's account isn't linked there | the user links it, then connects again |
| `That bank login was already used or took too long. Connect again.` | over 30 minutes, or the page was reloaded | connect again |
| `The bank allows no more fetches for now.` | the daily limit | wait: the server tries again by itself |
| `The bank didn't answer.`, `The bank reported an error.` | a fault at the bank | wait. If it lasts for days, try a new login |
| `Enable Banking answered “...”.` | an error code without a message of its own | look the code up in Enable Banking's documentation; add it to `messages` if it can come back |
| `Couldn't reach Enable Banking.` | no network, or the container's name server | the log has the reason; `bog-deploy`, "When it is down" |
| `The bank kept sending the same page.` | a fault in the bank's paging | wait; it protects against an endless loop |
| `The bank sent a payment without a reference.` | a row without `entry_reference`, which has no stable ID | look at how that bank numbers rows before accepting it |

An account that isn't linked at Enable Banking is missing from the login
**without any error**, if another one is linked. If one account of a bank
never gets payments, ask the user to check that first.

You can't log in for the user, and you never call Enable Banking to investigate:
it needs the stored key and uses up the day's fetches.

## Test it

`createBanks` takes its network, clock and storage as arguments, so tests use
invented ones. From `tests/banks.test.ts`:

```ts
const row = (entry_reference: string, amount: string, day: string, more: Partial<ApiTransaction> = {}, currency = "EUR") => ({ /* a booked row */ });
const card = row("a", "-8.5", "2026-12-20", { remittance_information: ["PAGAM. TRAMITE POS ... BAR CENTRALE 18/12-12:00"] });
const once = addFeed(emptyBlob(), feed("intesa", [card], { iban }));
assert.deepEqual(addFeed(once, feed("intesa", [card], { iban })), once);     // fetching again changes nothing
```

```sh
node --import tsx --test tests/banks.test.ts
```

For a new kind of row, test three orders: feed only, feed then statement,
statement then feed. All three must give one payment with one ID.

## Add a bank

1. Check that Enable Banking supports it, and what its rows contain, from the
   user's first fetch.
2. Add it to `banks` in `src/core/banks.ts`, `names` in `scripts/banks.ts` (its
   exact name and country there), and its `-api` format at the **end** of
   `formats` in `src/core/sources.ts` and in `formatLabels` in `src/ui/sources.ts`.
3. Write its reader in `readers`. If its rows print the fields that `identities`
   uses for that bank, fill them the same way, and the IDs match by themselves.
   Otherwise put its reference in `ids` and rely on `matchFeed`.
4. Compare a fetch with a statement of the same days before calling it done.

## Answer with

1. What the bank sent and what the app made of it, in masked or invented terms.
2. Whether existing payments change their ID or label.
3. What the user has to do: log in, link an account, or import a statement.
