---
name: bog-preview
description: Use to run bogwrangler on a copy of the ledger and look at it, after any visible change, to reproduce a UI bug, to take screenshots or to try agent tools.
---

# Preview a change

```sh
npm run preview                                                              # http://localhost:8789, or PORT=<port>
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8789/api/health    # 204: ready, after a few seconds
```

Start it in the background, since it runs until you stop it. If the port is in use, it asks
whether to stop what runs there. In the background it gets no answer and ends, so choose
another port. It builds this checkout and
runs what the image holds from `build/preview/`, on a fresh copy of the ledger in the main
checkout's `data/users/`. Only `--dev-user` differs from the deployed app: there is no
sign-in, and banks are off. Edits stay in the copy, and are gone at the next start.

After a change, stop it, run it again and reload the page.

`npm run preview -- --persistent` is no preview but the user's live app: `bog-deploy`.

## Screenshots for a pull request

They are public, so take them on the demo ledger, never on a copy of the user's:

```sh
npm run preview -- --demo    # http://localhost:8789, or PORT=<port>
```

`scripts/demo-ledger.ts` invents 2026: two accounts, bills, trips, repayments, a refund, payments
without a category and a transfer to confirm. The payments are the same at every start, so
two pictures differ only by your change. April has a trip abroad. Due dates and "next"
payments follow today's date.

If your change needs data that the demo lacks, add it there. Its names must stay invented.

For the picture from before the change, run the same command in a worktree of `origin/main`,
on another port.

## What to check

| Check | How | Look for |
|---|---|---|
| Desktop | 1440 x 900 | rows of cards end level; nothing cut off |
| Phone | 375 x 812 | no sideways scrolling; buttons big enough for a thumb; a detail opens as a dialog |
| The breakpoint | 899 and 900 px, if you changed a layout | not a mix of both layouts |
| Consistency | the changed page beside Transactions and Organize | same headings, fields, buttons and spacing (`bog-ui`) |
| Dark theme | **Dark mode** in the menu | enough contrast; no leftover light colour |
| Hidden amounts | **Hide amounts** in the menu | no amount readable, in hover cards either |
| An edit | change something and save | the notice appears; focus and scroll stay; it is there after a reload |
| Console | the browser's console | no errors, except the one below |

These look wrong and aren't:
- An embedded browser can refuse the service worker, with one console error. Test
  offline behaviour in a normal browser.
- The globe shows only country borders if the main checkout has no `data/maps/`.
