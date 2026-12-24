---
name: bog-preview
description: Run bogwrangler on made-up data and look at a change in a browser, without touching the live ledger. Covers the preview script that copies the working tree, seeds a demo ledger, builds and serves it on port 8789, signing in, updating it after a change, what the demo data contains and how to add to it, what to check at desktop and phone width, what looks wrong but isn't, and stopping it. Use after any visible change, to reproduce a UI bug, to take screenshots, to try agent tools, or whenever the app has to run outside Docker.
---

# Preview on made-up data

The server uses the `private/`, `dist/` and `maps/` beside its own files. Started
in this checkout, it opens the real ledgers. So the preview is a separate copy with
its own.

## Start it

```sh
sh .agents/skills/bog-preview/scripts/preview.sh <folder outside the repo> [port]     # port: 8789 unless given
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8789/api/health              # 204: ready, after a few seconds
```

It runs until you stop it, so start it in the background. It ends with
`bogwrangler running at http://127.0.0.1:8789, ledgers in <folder>/private/users`.
Check that this path isn't in the repo.

| Step | What the script does |
|---|---|
| copy | tracked and new files. What `.gitignore` names stays out: ledgers, statements, maps, `.env` |
| link | `node_modules`, so nothing is installed |
| seed | the first time only: a demo ledger, and an `.env` with one user |
| build and serve | `npm run build`, then `npm start` in the copy |

Sign in as `demo`. The password is at the end of
[demo-ledger.ts](scripts/demo-ledger.ts); it works only here.

**After a change**, stop the server, run the same command and reload the page. The copy
doesn't follow your edits by itself. The demo ledger stays, with everything you did
in it; for a fresh one, use a new folder.

## The demo ledger

| It has | It doesn't have |
|---|---|
| twelve months of payments in CHF and EUR, up to today | statement files to download |
| a salary, a rent, monthly bills | a bank connection |
| businesses with default categories, one person who pays back | shared purchases, until you link one |
| a trip, towns on the map | payments without an exchange rate |
| a monthly transfer between two accounts | transfers waiting for review |
| a few uncategorized payments | import problems |

If your change needs something else, create it in the app, or extend
[demo-ledger.ts](scripts/demo-ledger.ts) with invented payments, using the helpers of
`tests/fixtures.ts`. Never copy from the real ledger.

## What to check

| Check | How | Look for |
|---|---|---|
| Desktop | 1440 x 900 | rows of cards end level; nothing cut off |
| Phone | 375 x 812 | no sideways scrolling; buttons big enough for a thumb; a detail opens as a dialog |
| The breakpoint | 899 and 900 px, if you changed a layout | not a mix of both layouts |
| Consistency | the changed page beside Transactions and Organize | same headings, fields, buttons and spacing (`bog-ui`) |
| Dark theme | the theme button | enough contrast; no leftover light colour |
| Hidden amounts | the eye button | no amount readable, in hover cards either |
| An edit | change something and save | the notice appears; focus and scroll stay; it is there after a reload |
| Console | the browser's console | no errors, except the one below |

These look wrong and aren't:
- The current month has little income: the demo salary arrives on the 25th.
- An embedded browser can refuse the service worker, with one console error. Test
  offline behaviour in a normal browser.
- The globe shows only country borders, since the copy has no `maps/`.

## Stop it

Stop only the server you started. Then delete the folder, the link first, so that nothing follows
it into the real `node_modules`:

```sh
rm <folder>/node_modules && rm -r <folder>
```

## Answer with

1. What you looked at, at which widths, with a screenshot of what changed.
2. Anything that looked wrong, even if you didn't cause it.
3. Whether the preview still runs, and at which address.
