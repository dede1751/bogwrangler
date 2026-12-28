---
name: bog-preview
description: Run a copy of bogwrangler, with a copy of the user's ledger, and look at a change in a browser without touching the live one. Covers the preview script, what to check at desktop and phone width, and what looks wrong but isn't. Use after any visible change, to reproduce a UI bug, to take screenshots, to try agent tools, or whenever the app has to run outside a container.
---

# Preview a change

```sh
npm run preview                                                              # http://localhost:8789, or PORT=<port>
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8789/api/health    # 204: ready, after a few seconds
```

Start it in the background, since it runs until you stop it. If the port is in use, it asks
whether to stop what runs there: in the background it gets no answer and ends, so choose
another port. It builds this checkout and
runs what the image holds from `build/preview/`, on a fresh copy of the ledger in the main
checkout's `private/users/`. Only `--dev-user` differs from the deployed app: there is no
sign-in, and banks are off. Edits stay in the copy, and are gone at the next start.

After a change, stop it, run it again and reload the page.

`npm run preview -- --persistent` is no preview but the user's live app, on the real ledger
(`README.md`, "Develop"). Run it only when they ask: `bog-deploy`.

The payments you see are the user's: keep their names and amounts out of code, tests and
anything you share.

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
- The globe shows only country borders if the main checkout has no `maps/`.
