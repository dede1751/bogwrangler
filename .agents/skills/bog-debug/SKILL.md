---
name: bog-debug
description: Find out why bogwrangler shows something wrong, and fix the cause. Goes from evidence to cause to fix for payments that are missing, doubled or lost their label, totals and balances that look wrong, missing exchange rates, saves that fail (412, 413, 422, 428), a change that doesn't show up, an old version on the phone, and failing tests or builds. Includes the error messages with their causes, and wrong fixes to avoid. Use whenever the user reports that something is off, an error message appears, or a change has no effect.
---

# Find out what is wrong

A report of a wrong number is about real money, so find the payments behind it
before you look at code.

## 1. Get the evidence

**What the app thinks of a payment.** With the `bogwrangler` MCP server
connected, `search_payments` finds it and `get_payment` shows its label, links
and transfer pairs, and every field that each file printed. It reads the live
ledger with the deployed version's rules.

**What the files said**, without the MCP server, from a backup the user downloaded:

```sh
sqlite3 -json "file:<backup>.sqlite?mode=ro" "
  SELECT o.key, o.value FROM ledger_sections, json_each(data, '\$.observations') o
  WHERE name = 'sources' AND json_extract(o.value, '\$.description') LIKE '%<text>%'"
```

Each key is `<entry ID>|<format>`. Two formats under one ID are one payment. Two
IDs with the same account, amount and date are two payments to the app.

**What the user stored for it:**

```sh
sqlite3 "file:<backup>.sqlite?mode=ro" "
  SELECT name, json_extract(data, '\$.transactions.\"<entry ID>\"') FROM ledger_sections
  WHERE name IN ('annotations', 'connections')"
```

**What the server logged:** failures only. Errors that the user can solve appear on the page.

**The message itself:** [references/error-messages.md](references/error-messages.md).

## 2. A payment is wrong

| Symptom | Check | Cause and fix |
|---|---|---|
| **Missing** | the observations query | *No row:* the file wasn't imported, or it was pending when exported. Look at the bank's coverage on the Sources page. *Only an `-api` row, or none:* the feed's row was dropped because a file covers that day and doesn't list it (`unlisted`). *A row is there:* it is hidden by a filter, has amount 0, or matches `neutral` in `src/core/ledger.ts` |
| **Listed twice** | the IDs of both | *A file and the feed:* `matchFeed` missed the pair; compare amount, date and shop (`bog-banks`). *Two files:* the formats give different IDs; the Sources page offers to join them. *Two wallets, such as PayPal and the bank:* a transfer that wasn't recognized (next row) |
| **Counts as spending, but is a transfer** | the Internal transfers category filter, or `list_transfers` | *Waiting for review:* the user confirms it. *Not listed:* `findTransfers` has no evidence. If the other bank never prints its side, the answer is a transfer rule (`bog-reports`) |
| **Lost its label** | the stored annotation, and "Needs a look" on Sources | *The label exists under another ID:* the ID changed. Find what changed it (`bog-imports`, "The ID trap") and don't delete the orphan |
| **Has a label nobody set** | `get_payment`, or `resolveAnnotation` | it comes from a statement default, or from its person's or business's default |
| **In the wrong month** | its dates, and `month` in its annotation | reports use the day it was paid, not booked; a recurring payment can name another month (`reportedOn`) |
| **Wrong shop, person or town** | the observation's `merchant` and `counterparty` | *Wrong there:* the parser. *Right there:* another business's name is a longer match (`payeeFor`), or the place rules (`bog-reports`) |

## 3. A total is wrong

Compare the payments behind the number with what the user expects. In the app a
click on a chart part lists them; `report` and `query` of the MCP server give the
same figures. Then:

| Symptom | Usual cause | Where |
|---|---|---|
| Too high | a payment doubled, or a transfer counted as spending | section 2 |
| Too low | a payment is missing, or the switch "Net out repayments" is on | section 2, `repaidPurchases` |
| A month has a twelfth of a yearly bill | "Spread yearly bills" is on | `subscriptionSlice` in `src/core/subscriptions.ts` |
| `—` or "Exchange rates needed" | a payment has no rate for its booking date | `fetchQuotes`; the server tries again every five minutes, and logs `Couldn't load CHF exchange rates` |
| Two cards disagree | one doesn't use `cashFlows`, or uses another period or basis | compare their arguments in `src/ui/view.ts` |
| An edit is saved, but the total stays | code changed a ledger or report in place, or `fields` in `src/core/memo.ts` lacks the section | `bog-reports`, "The cache" |
| A balance is off by a payment | a row was skipped, or a file is missing in between | Sources page; `npm run check:statements` prints `Balance: ... off by` |

## 4. My change doesn't show up

Work down the list and stop at the first **no**.

1. **Is it in the build?** Search for a text you added; names are shortened:
   `npm run build && grep -l '<text>' dist/assets/*.js build/server.mjs`
2. **Is the preview new?** It is built when it starts. Stop it and run it again (`bog-preview`).
3. **Is it released and deployed?** `git tag --contains <commit>` names the versions that
   have it. Compare with the version the container runs (`bog-deploy`).
4. **Did the page reload?** An open page runs the old code until it is reloaded.
   On a connection that takes over 2.5 s, the phone app opens from its cache,
   which is the version before; the next opening has the new one.
5. **Does saved data win over it?** A saved dashboard doesn't get a new default
   card; it is under **+ Add widget**. A payment's own label beats a changed default.
6. **Is it an agent tool?** The connected `bogwrangler` server is the deployed
   one, and clients read the tool list only when they connect.

## 5. A save fails

| Status | Message | Meaning |
|---|---|---|
| 401 | `Sign in to continue.` | 30 days since the sign-in, or another tab signed out or signed in as someone else |
| 412 | shown only after five tries: `Another device is editing the ledger. Please try saving again.` | another save came first each time. If it always happens, `change` isn't a pure function of the ledger it is given |
| 413 | `Request is too large.` | over 64 MB in one request (`maxBodyBytes` in `scripts/server.ts`) |
| 422 | the message of `validateLedger` | the edit made an invalid ledger. The message names the section: fix the edit, not the check |
| 428 | `A ledger revision is required.` | a client that sends no `If-Match`. Use `updateLedger` |
| 500 | `Could not save shared data. Please try again.` | SQLite failed; the log has `Could not save shared ledger` with the reason (full disk, permissions) |
| none | `Shared server unavailable. Check your connection and try again.` | no answer in three tries: no network, or the container down |

The app or its container is down: `bog-deploy`, "When it is down".

## 6. Tests and builds

| Symptom | Cause | Fix |
|---|---|---|
| Server tests fail with `EPERM` or `EACCES` on `listen` | a sandbox forbids local ports | allow them for this command; don't skip the tests |
| `Cannot find module '../scripts/...'` in the image build only | the file is missing from `.dockerignore`, which lists what the image may contain | add `!scripts/<file>.ts` |
| The build works, the bundled server crashes at start | a package loads a file at runtime that esbuild didn't bundle | import it explicitly, as `scripts/mcp.ts` does with the pdf.js worker |
| `tsc` errors in files you didn't touch | another session's unfinished work | `git status`; tell the user, don't fix it for them |

## 7. Fix it

1. Reproduce it in a test with invented payments. If you can't, you haven't
   found the cause yet. `tests/fixtures.ts` builds most cases in three lines:
   ```ts
   const shop = movement("shop", "bank", -5000, "CHF", "payment");                        // booked 2026-01-05
   const salary = { ...movement("salary", "bank", 300000, "CHF", "payment"), bookedOn: "2026-01-25" };
   const flows = cashFlows(ledger([statement("january", [shop, salary])]), monthPeriod("2026-01"), "CHF");
   assert.deepEqual([flows.expenses, flows.income], [5000, 300000]);
   ```
2. Fix the function that decides it, then run the whole suite: other cards and
   the agent tools use the same function.
3. If the ledger itself is wrong, say which entries and how, and ask. Fix it in
   the app, through the MCP tools, or with a migration (`bog-deploy`).

## Fixes that do damage

| Situation | Wrong | Right |
|---|---|---|
| A parser fails on a column or row | ignore it, or wrap it in `try` | find out what it is. A skipped row is money missing from every total |
| Two equal payments share an ID | add the row number or file name to the ID | those differ between files, so every import would duplicate everything. Use a field that all formats print, with a migration |
| Edits are orphaned after a parser change | delete them with the button under "Needs a look" | they are the user's labels under the old IDs. Migrate the keys |
| A purchase counts twice through PayPal | exclude all payments whose text says PayPal | only the bank's row is a transfer: use a transfer rule |
| A payment is listed twice, or two cards disagree | hide or correct it in the view | make both reports give one ID, or both cards use `cashFlows` |
| The phone shows the old version | change or remove the service worker | reload once. It opened from the cache because the network was slow |
| Tests fail after your change | adjust the expected numbers | a changed total is a changed rule. Decide whether it was meant, and tell the user |
