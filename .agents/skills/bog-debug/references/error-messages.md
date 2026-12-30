# Error messages

The messages that don't explain themselves. `...` stands for a value. For the exact line,
search for the fixed part: `grep -rn 'has no anchor date' src scripts`.

## Reading a file (`src/sources/`)

Shown under the file's name in the import review, and by `check:statements`.

| Message | Cause | Fix |
|---|---|---|
| `Statement format not recognized. Use a Revolut, UBS, Intesa, Wise or PayPal export.` | another bank or kind of export, or the bank changed the first line | compare the first 400 bytes with `parse` in `src/sources/index.ts` |
| `Unknown columns: ...` | the bank added or renamed a column | `bog-imports`, "Parsers" |
| `Header row not found` | the first column is renamed, or the file is cut off | open the file; adjust the first entry of the column list |
| `A row has values beyond its header` | an unquoted separator inside a text, or a new column without a name | look at that row in the file |
| `Unclosed quoted cell` | the file is cut off | export it again |
| `Invalid amount: ...`, `Invalid date: ...` | another number or date style, often because the export language changed | pass the right decimal sign to `minor`, or export in the usual language |
| `Keep Revolut's file name, which carries the statement period` | the CSV was renamed | rename it back, with both dates as `2026-07-01_2026-09-30` |
| `Unknown Revolut state ... at row ...` | a state other than COMPLETED, PENDING and REVERTED | find out whether it moved money before adding it |
| `Unread line at ... in ...`, `Unexpected currency at ... in ...`, `Repeated ... at ... in ...` | the PDF's layout changed | print the line's cells with their x positions from `extractPdf`, and adjust `revolutPdf` |
| `Intesa statement does not reconcile` | a row read in the wrong column or skipped | add up debits and credits against the printed totals to find it |
| `Intesa balance summary missing`, `Intesa transaction detail section missing` | the layout changed, or another Intesa document | compare with an older statement |
| `Unrecognized Intesa row at ...`, `Unrecognized Intesa dates at ...`, `Unexpected Intesa row ...` | a row type not seen before | add its pattern in `src/sources/intesa.ts` |
| `... movement at ... has no anchor date` | the parser leaves out the date that `identities` needs | set it in the parser |
| `Two movements share entry ... in ...` | two rows of one file got the same ID | `identify` numbers twins, so the parser made the ID itself or ran twice on a row |

## Import and Sources page (`src/core/ledger.ts`, `scripts/server.ts`)

| Message | Cause | Fix |
|---|---|---|
| `These movements or their edits changed. Review the match again.` | the pair to join isn't a single match any more | reload Sources |
| `There is no import to undo.` | none of the last five imports is left | delete by migration, or restore a backup |
| `Undoing the last import would break edits on its payments: ...` | a repayment or refund link uses one of its payments | unlink it first. The rest of the message names the rule |

## Links, transfers and people (`src/core/`)

These protect the ledger's consistency. Fix the edit or the order of steps, never the check.

| Message | Cause |
|---|---|
| `A payment is in two transfers. Unlink one of them first.` | two pairs in `transfers` that the user confirmed or linked share a payment |
| `Invalid transfer link` | the two payments of a confirmed pair in `transfers` have the wrong signs |
| `A repayment needs a person on its incoming payment. ...` | the receipt has no person any more, for example because one of that person's other names was removed |
| `Change the receipt's Commercial refund category before linking it as a repayment.` | the receipt is linked or labelled as a refund |
| `Unlink the existing repayment before choosing another expense.` | the receipt is linked in full, or its links are of the other type |
| `These payments are already linked. Unlink them first to change the amount.` | the link took what was left when it was made |
| `Repayments must reference existing external transactions. Remove their links first.` | the payment is gone, or it became an internal transfer |
| `This transaction changed on another device. Review the updated fields before saving again.` | the same payment was edited elsewhere while its editor was open |
| `... already goes by that name.` | two businesses would match the same payments |

## Invalid ledger (`src/core/ledger-state.ts`)

`Invalid ledger schema`, `Invalid trips`, `Invalid places`, `Invalid sources`,
`Invalid account`, `Invalid source document`, `Invalid source movement`,
`Invalid source balance`, `Invalid source alias`, `Invalid main currencies`,
`Invalid exchange rates`, `Invalid transfer`, `Invalid transfer rule`, `Invalid category`,
`A permanent category is missing`, `Invalid person or business`, `Invalid payment label`, and in
`src/core/people.ts` `Invalid repayment.` and `Invalid trip repayment.`

- As the answer to a save (422): the new code wrote something that
  `validateLedger` doesn't allow. Correct the edit, or extend the check together
  with the type if the field is new.
- In the log, while the app says "Your ledger can't be read.": the stored ledger doesn't
  fit the running code. See `bog-deploy`, "When it is down".

## Bank connections

`bog-banks`, "When a connection fails".

## Exchange rates (`src/core/fx.ts`)

| Message | Cause |
|---|---|
| `Couldn't load exchange rates, so nothing was saved. ...` | Frankfurter is down, changed its answer or can't be reached. An import can be saved again; a bank fetch runs again when the app is used after 12 hours, or with **Refresh**. For a bank fetch, the log has the reason: `ENOTFOUND` means the container's name server (`bog-deploy`) |
| `There are no exchange rates from ... to ....` | the ledger has an account in the first currency without its `rates`: Frankfurter doesn't know that currency, the ledger or backup is from before `rates` existed (`bog-deploy`, "Migrate a ledger"), or code added payments without `withRates` |

## Requests (`scripts/server.ts`)

Saves: `bog-debug`, "A save fails". Agents: `bog-mcp`, "Check the result".

| Status and message | Cause |
|---|---|
| 422 `That file is not a bogwrangler backup, or it is damaged. Nothing was changed.` | the log has `Could not restore a ledger` with the reason. An `Invalid ...` there is a backup from a version that stored ledgers differently |
| 403 `Cross-origin requests are not allowed.` | a write from another site |
| 404 `Unknown API endpoint.` | a new client on an old server, or a typo |
| 500 `Your ledger can't be read. ...` | the log has the reason as its `cause`: `bog-deploy`, "When it is down" |
| 500 `Request failed.` | a bug, or a full disk; the log has `Request failed` with the stack |

## In the browser (`src/core/storage.ts`, `src/main.ts`)

| Message | Cause |
|---|---|
| `Shared server unavailable. Reconnect to save changes.` | the regular refresh failed. The page goes on showing the ledger it has, and says `Shared server reconnected.` when the server is back |
| `Another device changed the ledger. Try again.` | an undo met a newer save. It isn't repeated by itself, since it would undo something else |
| `Shared server did not supply a ledger revision.`, `Shared server did not confirm the saved revision.` | a proxy removes the `ETag` header |

## Starting up

Other failures: `bog-deploy`, "When it is down".

| Message | Cause |
|---|---|
| `--dev-user turns sign-in off, ...` | `OIDC_ISSUER` is set too. Drop one of the two |

## Signing in (`scripts/oidc.ts`)

The page says "That sign-in didn’t work. Try again." and the log has `Could not sign in` with one of these.

| Message | Cause |
|---|---|
| `... answered ...` with `invalid_client` | the client ID or secret differs from the provider's |
| `... answered ...` with `invalid_grant` | the provider refused the code: the redirect URL differs, or the code expired |
| `The provider calls itself ...` | `OIDC_ISSUER` isn't written as the provider writes it, often a slash at the end |
| `The provider refused the sign-in: ...` | the reason is the provider's own |
| `This browser started no such sign-in, ...` | the sign-in took over 10 minutes, or cookies are blocked |
| `The provider's ID token is not for this app.` | another client's token, or a clock that is off |
| `The provider's username cannot name a ledger.` | `preferred_username` is missing, or isn't a lowercase username |
