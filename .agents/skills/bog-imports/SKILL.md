---
name: bog-imports
description: Statement imports in bogwrangler, from a bank's file to merged payments. Covers the parsers in src/sources and their shared helpers, the source blob, entry IDs and why changing one orphans labels, merging and precedence between formats, statements against bank feeds, the checks under "Needs a look" on the Sources page (gaps, twins, balance mismatches, orphaned edits), which statements are due, adding a file format or a bank, and npm run check:statements. Use when a file must be read that isn't yet or is read wrongly, when "Unknown columns", "Statement format not recognized", "does not reconcile" or another parser error appears, or when merging, coverage or due dates change.
---

# Imports

How a file becomes payments:

```
file ── parse() ──────► one parser ──────► Blob        src/sources/index.ts, src/sources/<bank>.ts
                        records(), minor(), identify(), documentBlob()
Blob ── addStatements() ─► ledger.sources               src/core/sources.ts
        merge(), matchFeed(), drops what only the feed had
ledger.sources ── entries() ─► allTransactions()        src/core/sources.ts, src/core/ledger.ts
```

Nothing after the parser knows about file formats, and nothing before
`entries` is a payment yet. The server also keeps every original file, so once a
parser is fixed the user can import the same files again and get everything back.

## Where does the change go?

| The problem is... | Change | Existing example |
|---|---|---|
| a file nobody recognizes | the detection in `parse` (`src/sources/index.ts`), by content | `head.startsWith("Type,Product,Started Date")` |
| a column or row type that is new in a known format | that bank's parser: its column list or row pattern | `columns` in `src/sources/wise.ts` |
| a field that is read into the wrong place (shop, town, person) | the parser's field mapping, or for Intesa `intesaFields`, which three formats share | `src/sources/intesa.ts` |
| which file wins when two disagree | the order of `formats` in `src/core/sources.ts` | PDFs before CSVs, `-api` feeds last |
| one payment listed twice, by a file and the bank feed | `matchFeed` in `src/core/sources.ts` | PayPal's code beats the date |
| when the app asks for the next statement | `routines` in `src/core/statements.ts` | `ubs` is monthly, the others quarterly |
| how two entries become one ID | **stop**: read "Entry IDs" first | |

## Parsers

A parser takes an `Input` (name, bytes, SHA-256) and returns a `Blob` for one
document. `src/sources/wise.ts` is the shortest complete one. Its shape:

```ts
// Every column the bank prints. records() fails on one that isn't here.
const columns = ["TransferWise ID", "Date", "Date Time", "Amount", "Currency", /* ... */];

export function wiseCsv(input: Input) {
  const rows = records(csv(input), columns);
  const currency = oneCurrency(rows.map(({ cells }) => cells.Currency), "A Wise CSV") ?? "";
  const owner = rawAccount("wise", "balance", currency, "wallet");      // wise:balance:EUR
  const observations = rows.map(({ row, cells }) => observation(input, `row ${row}`, {
    account: owner.id, amount: minor(cells.Amount), kind: kindOf(cells.Description),
    dates: { started: "...", value: isoDate(cells.Date) },
    description: cells.Description, ids: { wise: cells["TransferWise ID"] },
    balanceAfter: minor(cells["Running Balance"]),
  }));
  return documentBlob(listing(input, "wise-csv", `Wise ${currency}`, [owner.id], dates),
    [owner], identify(observations, "wise"));
}
```

| Helper (`src/sources/common.ts`) | Does | Throws |
|---|---|---|
| `csv(input, separator, encoding)` | splits quoted text; UBS cards need `";"` and `"windows-1252"` | `Unclosed quoted cell` |
| `records(rows, columns)` | finds the header row, returns cells by name; a listed column the file lacks reads as `""` | `Unknown columns: ...`, `Header row not found`, `A row has values beyond its header` |
| `minor(text, decimal)` | `"1.234,50"` with `","` → `123450` | `Invalid amount: ...` |
| `isoDate(text)` | `02.10.2026`, `Oct 2, 2026` and Excel day numbers → `2026-10-02` | `Invalid date: ...` |
| `document(...)`, `listing(...)` | names the file by bank, kind and days. `listing` is for exports that don't print their period | `This file lists no movements, so there is nothing to import` |

Rules:
- **Read every column and line, and throw on the rest.** When a bank adds a
  column, `records` stops the import with its name. Add the column to the list and
  map it to a field, or leave a comment saying why it isn't read, like the one
  above `columns` in `src/sources/wise.ts`.
- **Recognize files by content.** Browsers and phones rename downloads. The
  Revolut CSV is the exception: only its name holds the period.
- **Skip pending movements** until they complete, and reverted ones always. A
  pending row can still change its date and amount, which would change its ID.
- **Sums must hold.** If a statement prints opening and closing balances, check
  them in the parser, as `intesaPdf` does, or store them so `reconcile` can.

What each bank's files contain and their traps: [references/formats.md](references/formats.md).

## Entry IDs

`identify` gives each observation its ID: a hash of
`<account>/<anchor>/<amount>/<discriminator>#<n>`. `identities` picks the anchor
and discriminator for each bank from fields that **all** its formats print, so a
payment gets the same ID from the CSV, the PDF and next year's export:

| Bank | Anchor | Discriminator |
|---|---|---|
| Revolut | day completed | running balance (feed: the bank's reference) |
| Intesa | value date | time paid, else the transfer's code |
| UBS | booking date | transaction number (the card CSV prints none) |
| PayPal, Wise | day started | transaction code |

Movements that agree in all of that are **twins** and get `#0`, `#1`, ... by time
of day, or by their order in the file when it prints no times.

**The ID trap.** Labels, people, repayments and transfer decisions are stored
under this hash. A change to `identities`, to an account's ID, or to how a parser
reads an anchor, amount or discriminator gives existing payments new IDs. The
next import then lists them all as new, and the user's labels stay behind as
orphans. Such a change needs a migration that carries every key over
(`bog-deploy`, "Migrate a ledger"). To see whether yours is one, compare the IDs
before and after on real files:

```sh
node --import tsx .agents/skills/bog-imports/scripts/entry-ids.ts > <scratch folder>/before.txt   # before your change
node --import tsx .agents/skills/bog-imports/scripts/entry-ids.ts > <scratch folder>/after.txt    # after it
comm -3 <scratch folder>/before.txt <scratch folder>/after.txt | wc -l                            # 0: every ID is kept
```

## Merging

| Situation | What happens | In |
|---|---|---|
| same file again | nothing: documents are keyed by the file's SHA-256 | `merge` |
| two files of one format list a movement | the newer document wins field by field; a field only the older one had is kept | `merge`, `fieldSources` |
| a newer file of the format covers all an older one's days and movements | the older file goes, unless a detail comes only from it. UBS exports always start when the account opened, so each replaces the last | `dropSuperseded` |
| two formats list a movement | one entry with the fields of both; where they differ, the format earlier in `formats` wins | `entries` |
| a file lists what the feed already had | one entry, under the ID the ledger already used, so labels stay | `matchFeed`, `addStatements` |
| only the feed has it, on a day the files cover | dropped, unless the user edited it. The last seven days of a file are exempt, since a card payment can still settle | `unlisted`, `settling` |
| two formats give one movement different IDs | both stay and are reported as a gap; the user can join them, which adds an alias | `joinMovements` |

The import review shows what the files add before anything is saved: new
payments, details that known payments gained, and values a newer file replaces
(`changes`). Labels the user drafts there give way to labels saved meanwhile
(`applyImportDraft`).

`merge` gives the same result in any order and any number of times, and
`check:statements` tests that on real files. Keep it that way.

## Checks under "Needs a look"

The Sources page lists what `sourceIssues` (`src/core/ledger.ts`) finds:

| Problem | Found by | Usual cause | Fix |
|---|---|---|---|
| a movement in one format and not in another, on days both cover | `coverageGaps` | the two formats date or name it differently, so it has two IDs | join the pair in the app. If a whole format does it, fix the parser |
| movements that don't add up to the next balance | `reconcile`, for balances from files only | a row skipped or misread, or a file missing in between | compare the days named with the file |
| one ID in two files that don't overlap | `collisions` | two real payments alike in every field of the ID | a better discriminator, with a migration |
| edits without a payment | `orphans` | an ID changed, or an import was undone | find out why before deleting them |

The app offers to join two gaps only when each is the other's single match: same
account and amount, at most 7 days apart, in different formats, and not both edited.

## Which statements are due

`routines` in `src/core/statements.ts` names each bank's files and how often they
are imported; `statementPlan` works out the next days to export.

- A quarter is complete when **every** file reaches its last day; for Revolut, in
  each currency that was used.
- PayPal's CSV prints no period and ends at its last payment. It counts as
  complete unless the bank feed has a later one.
- UBS is due a month after the last day of its account CSV.
- A bank without a routine only keeps its history, as Wise does.

## Add a format

1. Ask the user for a real file and put it in `statements/` (gitignored). List
   its row types, and compare them with a file of the bank's other format.
2. Add the format to `formats` in `src/core/sources.ts`, above those it should
   win against, and to `formatLabels` in `src/ui/sources.ts`.
3. Write the parser in the bank's file, and detect it in `parse`.
4. Check that it gives the **same entry IDs** as the bank's other formats for
   days both cover: `check:statements` must not print `Only in <format>` for them.
5. If the user should import it regularly, add it to `routines` in
   `src/core/statements.ts`.
6. Test it in `tests/parsers.test.ts` with invented rows in the real file's
   shape, odd ones included. No real shop, name, IBAN or amount.

A new **bank** also needs:
- its name in `sourceLabels` (`src/core/model.ts`), from which the `SourceId` type follows;
- its line in `identities` (`src/core/sources.ts`);
- its format in `tests/fixtures.ts` and its short name in `shortSources` (`src/ui/view.ts`);
- its evidence for transfers in `findTransfers`, if its texts name the other bank (`bog-reports`).

## Check the result

```sh
node --import tsx --test tests/parsers.test.ts tests/sources.test.ts tests/statements.test.ts
npm run check:statements                 # reads statements/, changes nothing
npm run check:statements -- <folder>     # or another folder
```

| `check:statements` prints | Meaning |
|---|---|
| `12 files, 3480 movements, 18 balances` | the totals, always printed |
| `<file> <message>` | that file couldn't be parsed |
| `Only in revolut-csv ...` | a gap: the other format covers that day and lacks it |
| `Twins given one ID: ...` | a collision |
| `Balance: <account> <from> to <to> off by <x>` | movements missing or misread between two balances |
| `Merge results differ by order, batch size, or repetition` | `merge` is no longer a plain union |

Compare with its output before your change (`git stash` would also hide other
sessions' work, so run it first): old files can have known findings. It names
real payments, so don't copy its output into tests, skills or commits.

## Answer with

1. Which row, column or rule was wrong, in which format, and the file you changed.
2. Whether any entry ID changes, and what you compared to know.
3. `check:statements` before and after, or that there was no real file to try.
4. Which files the user has to import again, if any.
