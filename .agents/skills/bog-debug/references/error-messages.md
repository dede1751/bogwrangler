# Error messages

Every message the app, the server and the tools can show, except the ones that
only ask for a missing field ("Enter a trip name of up to 100 characters.").
`...` stands for a value. To find the exact line, search for the fixed part:
`grep -rn 'has no anchor date' src scripts`.

## Reading a file (`src/sources/`)

Shown under the file's name in the import review, and by `check:statements`.

| Message | Cause | Fix |
|---|---|---|
| `Statement format not recognized. Use a Revolut, UBS, Intesa, Wise or PayPal export.` | another bank or kind of export, or the bank changed the first line | compare the first 400 bytes with `parse` in `src/sources/index.ts` |
| `Unknown columns: ...` | the bank added or renamed a column | add it to the parser's column list and map it, or note why it isn't read. Never loosen `records` |
| `Header row not found` | the first column is renamed, or the file is cut off | open the file; adjust the first entry of the column list |
| `A row has values beyond its header` | an unquoted separator inside a text, or a new column without a name | look at that row in the file |
| `Unclosed quoted cell` | the file is cut off | export it again |
| `Invalid amount: ...`, `Invalid date: ...` | another number or date style, often because the export language changed | pass the right decimal sign to `minor`, or export in the usual language |
| `This file lists no movements, so there is nothing to import` | an empty period, or only pending movements | nothing to do |
| `... holds one currency` | rows in several currencies in a format that has one | export per currency |
| `Keep Revolut's file name, which carries the statement period` | the CSV was renamed | rename it back, with both dates as `2026-07-01_2026-09-30` |
| `Unknown Revolut state ... at row ...` | a state other than COMPLETED, PENDING and REVERTED | find out whether it moved money before adding it |
| `Use a Revolut per-account statement` | the consolidated PDF of all accounts | export per account |
| `Unread line at ... in ...`, `Unexpected currency at ... in ...`, `Repeated ... at ... in ...` | the PDF's layout changed | print the line's cells with their x positions from `extractPdf`, and adjust `revolutPdf` |
| `Intesa statement does not reconcile` | a row read in the wrong column or skipped | add up debits and credits against the printed totals to find it |
| `Intesa balance summary missing`, `Intesa transaction detail section missing` | the layout changed, or another Intesa document | compare with an older statement |
| `Unrecognized Intesa row at ...`, `Unrecognized Intesa dates at ...`, `Unexpected Intesa row ...` | a row type not seen before | add its pattern in `src/sources/intesa.ts` |
| `... movement at ... has no anchor date` | the parser leaves out the date that `identities` needs | set it in the parser |
| `Two movements share entry ... in ...` | two rows of one file got the same ID | `identify` numbers twins, so the parser made the ID itself or ran twice on a row |

## Import and Sources page (`src/core/ledger.ts`, `scripts/server.ts`)

| Message | Cause | Fix |
|---|---|---|
| `...: Already imported` | the same file, byte for byte | nothing. If the original was missing on the server, this adds it |
| `...: Exceeds the 50 MB limit` | not a normal statement | |
| `These movements or their edits changed. Review the match again.` | the pair to join isn't a single match any more | reload Sources |
| `There is no import to undo.` | none of the last five imports is left | delete by migration, or restore a backup |
| `Undoing the last import would break edits on its payments: ...` | a link or confirmed transfer uses one of its payments | unlink it first. The rest of the message names the rule |

## Links, transfers and people (`src/core/`)

These protect the ledger's consistency. Fix the edit or the order of steps, never the check.

| Message | Cause |
|---|---|
| `Same-currency transfers must match after fees.` | the two amounts differ, so it isn't one transfer |
| `Unlink the existing transfer first.` | one leg already belongs to a pair the user linked |
| `A transaction is confirmed in multiple transfer pairs. ...` | two confirmed pairs share a leg. When it appears on load, a stored decision conflicts with newly detected pairs |
| `This pair has changed. Review the current transfers again.` | an import changed the candidates since the page was drawn |
| `Invalid transfer link` | a leg of `transferLinks` is gone or has the wrong sign |
| `Save a person on this incoming payment before linking it.` | a repayment needs to know who paid |
| `Change the receipt's Commercial refund category before linking it as a repayment.` | the receipt is linked or labelled as a refund |
| `Unlink the existing repayment before choosing another expense.` | the receipt is linked in full, or its links are of the other type |
| `This purchase is already paid back in full.` | nothing is left of it to link |
| `These payments are already linked. Unlink them first to change the amount.` | the link took what was left when it was made |
| `Repayments exceed the purchase amount.`, `Allocated repayments exceed the incoming payment.` | more linked than was paid |
| `Repayments must reference existing external transactions. Remove their links first.` | the payment is gone, or it became an internal transfer |
| `No ... to ... rate was found for ....` | a repayment in another currency, and no exchange rate for that day |
| `Unlink ...'s repayments first, or merge them into another person.` | deleting a person who has repayments |
| `Its repayments need a trip: ...` | deleting a trip that was paid back as a whole |
| `This transaction changed on another device. Review the updated fields before saving again.` | the same payment was edited elsewhere while its editor was open |
| `... already goes by that name.` | two businesses would match the same payments |

## Invalid ledger (`src/core/ledger-state.ts`)

`Invalid ledger schema`, `Invalid trips`, `Invalid places`, `Invalid sources`,
`Invalid account`, `Invalid source document`, `Invalid source movement`,
`Invalid source balance`, `Invalid source alias`, `Invalid FX quote`, `Invalid transfer decision`,
`Invalid transfer rule`, `Invalid annotations`, `Invalid category`,
`Invalid transaction annotation`, and in `src/core/people.ts` `Invalid people or connections.`,
`Invalid business.`, `Invalid person.` and the like.

- As the answer to a save (422): the new code wrote something that
  `validateLedger` doesn't allow. Correct the edit, or extend the check together
  with the type if the field is new.
- In the log at startup: the stored ledger doesn't fit the running code. Usually
  a change of format was deployed without its migration, or rolled back after it.
  Restore the matching backup or run the migration. Don't delete the section.

## Bank connections (`scripts/banks.ts`)

Shown per bank on the Sources page. What to do about each: `bog-banks`, "When a
connection fails".

## Exchange rates (`src/core/fx.ts`)

| Message | Cause |
|---|---|
| `Exchange-rate service returned ...`, `Unexpected FX response` | Frankfurter is down or changed its answer. The import is saved anyway, and the server tries again every five minutes |
| `Couldn't load ... exchange rates` (log) | the same, with the reason after it. `ENOTFOUND` means the container's name server (`bog-deploy`) |

## Requests (`scripts/server.ts`)

| Status and message | Cause |
|---|---|
| 401 `Sign in to continue.` | no valid session |
| 401 `An agent token is required.` | `/mcp` without a token, or with one from before a password change |
| 403 `Host is not allowed.` | the address isn't localhost or `BOGWRANGLER_HOST` |
| 403 `Cross-origin requests are not allowed.` | a write from another site |
| 404 `Unknown API endpoint.` | a new client on an old server, or a typo |
| 404 `This upload address has expired.` | an agent's import older than an hour, or the server restarted |
| 415 `Expected application/json.` | a missing `Content-Type` |
| 409, 412, 413, 422, 428 | `bog-debug`, "A save fails" |
| 500 `Request failed.` | a bug; the log has `Request failed` with the stack |

## In the browser (`src/core/storage.ts`, `src/main.ts`)

| Message | Cause |
|---|---|
| `Shared server unavailable. Check your connection and try again.` | a save got no answer in three tries, or a read in one. The edit is still in its form |
| `Shared server unavailable. Reconnect to save changes.` | the regular refresh failed. The page goes on showing the ledger it has, and says `Shared server reconnected.` when the server is back |
| `Another device is editing the ledger. Please try saving again.` | five conflicts in a row; `bog-debug`, "A save fails" |
| `Another device changed the ledger. Try again.` | an undo met a newer save. It isn't repeated by itself, since it would undo something else |
| `Shared server did not supply a ledger revision.`, `Shared server did not confirm the saved revision.` | a proxy removes the `ETag` header |

## Starting up

| Message | Cause | Fix |
|---|---|---|
| `Run npm run add-user and put the result in .env` | `BOGWRANGLER_USERS` is empty | the user runs it and edits `.env` |
| `No users. Create one with npm run add-user ...`, `Invalid user entry for "..."` | the entry is missing, or was cut off when it was pasted | the user pastes the whole entry again |
| `Invalid PORT.` | | |
| `Name one of the users in BOGWRANGLER_USERS.` | `agent-token` with an unknown name | |

## Agent tools (`scripts/mcp.ts`, `scripts/agent-data.ts`, `scripts/agent-sql.ts`)

| Message | Cause |
|---|---|
| `No payment has the ID ....` | an ID from memory or from another ledger; search again |
| `None of the ... is called “...”. Check the list_items tool.` | a name that doesn't exist, or is spelled differently |
| `Several ... are called “...”` | use the ID from the message |
| `That import was already saved or has expired. Start a new one.` | an hour passed, or the server restarted |
| `Write one SELECT statement, which may start with WITH.` | anything else is refused |
| `Connect ... in the app first.` | `refresh_bank` without a login |
