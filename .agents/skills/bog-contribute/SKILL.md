---
name: bog-contribute
description: Use to write or implement a bogwrangler issue, to commit, push, or open or merge a pull request, and to fix a red CI check.
---

# Issues and pull requests

**What you send to GitHub stays public**, also after you delete it. This includes branch
names, logs and screenshots.

Titles are `<area>: <lowercase imperative>`, 80 characters at most. The area is a part of the
app (`imports`, `banks`, `reports`, `storage`, `ui`, `mcp`) or of the repo (`ci`, `docs`,
`deps`, `image`). Bodies have no headings and no template.

## Issues

Say what happens now and why that is a problem, with the exact error. Then say what must
change. Leave out the implementation, unless the choice matters.

## Pull requests

- Open them as drafts. A squash merge turns the title and body into the commit on `main`.
- Write one to four sentences: what changes, why, and what the diff does not show, such as
  a check you left out.
- For every visible change, attach screenshots of the parts that changed, before and after,
  at each width that changed: `--attach '<file>.png#<what it shows>'` on `gh pr create`.
  Take them with `npm run preview -- --demo`, on invented data (`bog-preview`).
- Say so if a total, a label or an entry ID changes, or if a ledger needs a migration.
- End with `Closes #<issue>` if there is one.

```
imports: keep both payments when a CSV repeats a row

UBS writes two equal purchases on one day as two identical rows, and the second one was
dropped as a duplicate. Count equal rows within a file, so each gets its own entry ID.
IDs of payments that are already imported stay the same.
```

## Checks

CI runs `npm run lint`, `npm run check:skills`, `npm test` and the image build. Only CI runs
ShellCheck on `scripts/*.sh`. Run `docker build .` yourself if you changed `Dockerfile` or
`.dockerignore`. Never weaken a check to make it pass.

A new worktree needs `npm ci`. `npm run preview` finds the ledger in the main checkout.
