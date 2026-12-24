# Common wrong answers

Fixes that look right and do damage here. Check yours against this list.

| Situation | Wrong answer | Right answer |
|---|---|---|
| `Unknown columns: ...` | make `records` ignore columns it doesn't know | add the column to that parser. The error exists so that a new fee or currency column is never dropped in silence |
| A parser fails on one row | skip the row, or wrap it in `try` | find out what the row is. A skipped row is money missing from every total |
| Two equal payments share an ID | add the row number or file name to the ID | those differ between files, so every import would duplicate everything. Use a field that all formats print, with a migration |
| A payment is listed twice | hide duplicates in the view, or delete one in SQLite | make both reports give one ID, let `matchFeed` pair them, or join them on the Sources page |
| Orphaned edits after a parser change | delete them with the button under "Needs a look" | they are the user's labels under the old IDs. Migrate the keys, then check that no orphan is left |
| The PayPal side of a card payment is missing | make the parser invent the top-up | a transfer rule in the ledger, from its start date |
| A purchase counts twice through PayPal | exclude all payments whose text says PayPal | the bank row is a transfer to PayPal, the PayPal row is the purchase. Only the first is excluded |
| A total should ignore some shop | put its name in the code | label it, set a default on the business, or add a rule on the Organize page |
| An exchange rate is missing | use 1, 0 or the nearest rate there is | leave the value `undefined` and count it as missing, so that the card says so |
| A total differs between two cards | correct one card's sum in the view | both should come from `cashFlows` with the same period, basis and options |
| An edit doesn't show in a report | clear the cache by hand, or bypass `derived` | return new objects from the edit, and list the section in `fields` (`src/core/memo.ts`) |
| `validateLedger` refuses a save | loosen the check | the edit broke a rule that other code relies on. Fix the edit |
| An old ledger lacks a new field | read both shapes, with a fallback for the old one | make the field optional if "absent" means something; otherwise migrate the one ledger |
| Data has to be corrected | `sqlite3 private/users/<name>.sqlite "UPDATE ..."` while the app runs | the app, the MCP tools, or a script with the container stopped. A write from the host corrupted this file once |
| You want to see your change | `npm start` in this checkout | `bog-preview`. `npm start` opens the live ledger a second time |
| The phone shows the old version | change or remove the service worker | reload once. It opened from the cache because the network was slow |
| A new card isn't on the dashboard | add it to the user's saved layout | it is under **+ Add widget**; the layout is the user's |
| The user asks why spending is high | read the SQLite file and add up amounts | `report` of the MCP server: it applies the rules for transfers, repayments and yearly bills |
| A bank connection stopped | call Enable Banking with the stored key to look | read the error on the Sources page. Each call spends the bank's daily allowance |
| Tests fail after your change | adjust the expected numbers | a changed total is a changed rule. Decide whether it was meant, and tell the user |
