---
name: bog-banks
description: Use when a bank connection through Enable Banking fails, stops or asks for a login ("The bank allows no more fetches for now", "None of your accounts is linked"), when a fetched payment is wrong, doubled or missing, or to connect another bank or change when it fetches.
---

# Bank connections

A connection fills the days between the last statement and today. **Statements
stay the record**: when one covers a day, it replaces what the connection said
about it (`bog-imports`, "Merging"). So a small inaccuracy in a feed is
acceptable; a feed that changes payments a statement already has isn't.

`scripts/banks.ts` has the requests and logins, `src/sources/enablebanking.ts` the
reading of rows (`addFeed`, with one reader per bank in `readers`).

The key, sessions and pending logins are in the SQLite table `banks` (`bog-storage`,
"SQLite"). Never print it.

## Setting up and logging in

The user's steps are in `README.md`, "Bank connections". Beyond those:
- The redirect URL is `<PUBLIC_URL>/api/banks/callback`.
- The key file is named after the app's ID, so it must keep its name.
- Sources offers a new login 21 days before the end, and every page reminds at 7.

What happens at a login:

```
connect  ─ /auth ─► the bank's address, with a random state valid once, for 30 minutes
bank     ─ redirect ─► /api/banks/callback     needs no session, which may have ended meanwhile
app      ─ POST ─► /api/banks/finish ─ /sessions ─► stores the session, starts the first fetch at once
```

The first fetch must start at once: Revolut gives full access for only five
minutes after the login. Registering the app can't be automated: linking
accounts has no documented interface, and Enable Banking's terms restrict it.

## When it fetches

Nothing runs on a timer. Any request from the app or an agent's read tool calls `fetchDue`,
which asks each bank that was not asked for 4 hours:

- **The app** doesn't wait. It shows what the ledger has, and loads the new payments with its
  next refresh, within 30 seconds.
- **An agent** waits for the banks, since it would not come back later.

| Event | What the server does | In `scripts/banks.ts` |
|---|---|---|
| first fetch after a login | asks for all the bank offers (`strategy: "longest"`) | `fetchFeed` |
| later fetches | ask for the last 14 days, since payments book late | `fetchFeed` |
| before each fetch | stores the time (`asked`), so a failure or a crash also waits 4 hours | `run` |
| ended login (`endedCodes`) | none until the user logs in again | `run` |
| the user presses Refresh | fetches now, and sends the browser's name | `refresh` |

EU rules allow a bank to refuse more than four fetches a day that the user
didn't ask for. The browser's name in `Psu-User-Agent` marks one that the user
asked for. **Never send it for a fetch that `fetchDue` starts.** At one every 4 hours, a page that
stays open all day makes up to six, so a bank can refuse the last ones. The app then tries again
4 hours later, and **Refresh** still works.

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

Some rows have not been seen yet: a Revolut exchange, a PayPal purchase in another
currency, and a pending payment that later books. It is also not known whether references
survive a new login. If you meet one, compare it with the statement and add it to the table above.

## When a connection fails

Look at the error per bank on the Sources page, or `bank_connections` in
`list_sources` of the `bogwrangler` MCP server. Causes outside Enable Banking are
in the server's log. Messages that explain themselves are not listed.

| Message | Cause | Fix |
|---|---|---|
| `The redirect URL is missing from your Enable Banking app.` | the callback was removed there, or the host changed | the user adds `<PUBLIC_URL>/api/banks/callback` |
| `This server has no HTTPS address yet.` | the server runs without `PUBLIC_URL`, as `npm run preview` does | |
| `The app is not active yet. ...`, `No accounts are linked to your Enable Banking app yet.` | no account linked | the user links one at Enable Banking |
| `None of your ... accounts is linked to the app. ...` | logged in, but this bank's account isn't linked there | the user links it, then connects again |
| `The bank allows no more fetches for now.` | the daily limit | wait 4 hours; the app then tries again when it is used |
| `The bank didn't answer.`, `The bank reported an error.` | a fault at the bank | wait. If it lasts for days, try a new login |
| `Enable Banking answered “...”.` | an error code without a message of its own | look the code up in Enable Banking's documentation; add it to `messages` if it can come back |
| `Couldn't reach Enable Banking.` | no network, or the container's name server | the log has the reason; `bog-deploy`, "When it is down" |
| `The bank kept sending the same page.` | a fault in the bank's paging | wait; it protects against an endless loop |
| `The bank sent a payment without a reference.` | a row without `entry_reference`, which has no stable ID | look at how that bank numbers rows before accepting it |

An account that isn't linked at Enable Banking is missing from the login
**without any error**, if another one is linked. If one account of a bank
never gets payments, ask the user to check that first.

You can't log in for the user. Never call Enable Banking to investigate, since that needs
the stored key and uses up the day's fetches.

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
2. Add the bank to `banks` in `src/core/banks.ts`, and its exact name and country there to
   `names` in `scripts/banks.ts`. Add its `-api` format at the **end** of `formats` in
   `src/core/sources.ts`, and to `formatLabels` in `src/ui/sources.ts`.
3. Write its reader in `readers`. If its rows print the fields that `identities`
   uses for that bank, fill them the same way, and the IDs match by themselves.
   Otherwise put its reference in `ids` and rely on `matchFeed`.
4. Compare a fetch with a statement of the same days before calling it done.
