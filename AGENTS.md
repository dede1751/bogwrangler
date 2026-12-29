# Bogwrangler

A self-hosted finance tracker (PWA) built from bank statements: TypeScript, Vite
and SQLite, in one container, used by one person every day. "The user" is whoever
runs this checkout.

For any question about the app, its data, its reports or its deployment, load the
`bog-start-here` skill first. It explains the system and routes to the task skills.
If your agent doesn't load skills by itself, read `.agents/skills/<name>/SKILL.md`.

Read `.agents/STYLE.md` before you write code.

## Agent policy

- **Checks and previews: run them yourself.** `npm run lint`, `npm test` and
  `npm run build` after every code change. Look at anything visible with
  `npm run preview` (`bog-preview`), at desktop and phone width.
- **Reading the live ledger** is fine, through the `bogwrangler` MCP tools.
- **Writing to it** needs the user's request, and a backup before a bulk edit.
  Write through the running server (its API or the MCP tools), never to the file:
  a second process corrupts it.
- **Never run `npm start` in this checkout**: it opens the ledgers in `data/`,
  which may be the user's. `npm run preview` copies them, but
  with `--persistent` it runs the live app: only when the user asks.
- **Releasing, deploying, migrating or restoring a ledger:** only when the user
  asks for it (`bog-deploy`). A request to change the code isn't one.
- **This repository is public. Private data** stays out of Git, Docker images,
  tests, skills and shared output. It is everything in `data/`, statements and backups, and
  the names, shops, towns, trips, dates and amounts in them. Test with
  made-up data: don't adapt a real payment by changing its name. Never print client
  secrets, bank keys or tokens.
- **Keep the user's work.** Annotations, people, repayment links, transfer
  decisions and dashboard layouts survive every change.
- **Every change goes through a pull request** (`bog-contribute`), never straight to `main`.
- **Commit, push, open a pull request or merge** only when the user asks for that step.
  Never turn on auto-merge by yourself.
- Run `git status` first: other sessions may have unfinished work here. Leave their
  changes alone, and out of your commit.

## Where things go

- `src/sources/`: one parser per bank. Whatever is specific to a bank's file stays
  here; the rest of the app sees only the fields of `Observation`.
- `src/core/`: the ledger, every report, and saving. No DOM, since the server and
  the tests run it too. A rule about money goes here and never in a view.
- `src/ui/`: pages and charts, as functions that return HTML. `src/main.ts`: state
  and events.
- `scripts/`: the server and command-line tools. HTTP stays in
  `scripts/server.ts`, SQLite in `scripts/ledger-store.ts`. A new file that the
  server imports also goes in `.dockerignore`, or the image build fails.
- The browser saves only through `updateLedger` in `src/core/storage.ts`.
- Lists of shops, people, towns and custom categories go in the ledger, edited on
  the Organize page (example: `places`), never in code.
- No code for older ledger formats. A one-off migration script does the change
  once and stays outside the repo.
- `README.md` is the human documentation. There is no `docs/` directory, and plans
  and progress notes don't go in the repo. What lasts of them goes in a skill.

## Keeping the skills current

- When a skill disagrees with the code, follow the code and fix the skill in the
  same change.
- When you rename, move or change a file, function, message or command, run
  `grep -rn '<name>' .agents/skills AGENTS.md README.md` and update what it finds
  in the same change.
- Write in simple English (ASD-STE100), in the active voice, to the reader as "you".
  Put the most important information first. Do not guess a value: check it against the
  code. Leave out filler and praise.
- Add to a skill only what an agent got wrong or couldn't find. Prefer the
  command that shows a value over the value itself. Keep each fact in one
  file and link to it from the others. What a person needs to run the app goes in
  `README.md`, policy goes here, and the rest goes in a skill, with detail in `references/`.
- After editing skills, `AGENTS.md` or `README.md`, run `npm run check:skills`.
