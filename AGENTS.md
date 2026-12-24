# Bogwrangler

A self-hosted finance tracker (PWA) built from bank statements: TypeScript, Vite
and SQLite, in one Docker container, used by one person every day.
Each installation has its own ledgers, and "the user" is whoever runs this checkout.
If there is no `.env` yet, start with the `bog-setup` skill.

For any question about the app, its data, its reports or its deployment, load the
`bog-start-here` skill first. It explains the system and routes to the task
skills in `.agents/skills/` (Agent Skills format: one `<name>/SKILL.md` each). If
your agent doesn't load skills by itself, read `.agents/skills/<name>/SKILL.md`
directly. `.claude/skills` only points Claude Code there.

## Agent policy

- **Tests, builds and previews: run them yourself.** `npm test` and
  `npm run build` after every code change. Look at anything visible with
  `bog-preview`, which runs a copy on made-up data, at desktop and phone width.
- **Reading the live ledger** is fine: through the `bogwrangler` MCP tools, or with
  `sqlite3 "file:private/users/<name>.sqlite?mode=ro" '<query>'`.
- **Writing to it** needs the user's request, and a backup before a bulk edit.
  Write through the running server (its API or the MCP tools), or stop the
  container first. SQLite's locks don't hold across the Docker bind mount, and a
  write from the host while the container ran corrupted the file once.
- **Never run `npm start` in this checkout** while the container runs: it opens
  the same ledger files.
- **Deploying, restarting the container, migrating or restoring a ledger:** only
  when the user asks for it (`bog-deploy`). A request to change the code isn't one.
- **This repository is public. Private data** stays out of Git, Docker images,
  tests, skills and shared output: statements and PDFs, everything in `private/`, ledger exports, `maps/`,
  `.env`, and the names, shops, towns, trips, dates and amounts in them. Test with made-up
  data and an isolated ledger: don't adapt a real payment by changing its name. Never print `.env`, bank keys or tokens.
- **Keep the user's work.** Annotations, people, repayment links, transfer
  decisions and dashboard layouts survive every change.
- Work on `main`, without branches or PRs. Commit only when asked; never push
  unless asked. Run `git status` first: other sessions may have unfinished work
  here. Leave their changes alone, and out of your commit.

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
- Use what is there before adding a dependency, a helper or a control.
- `README.md` is the human documentation. There is no `docs/` directory, and plans
  and progress notes don't go in the repo. What lasts of them goes in a skill.

## Keeping the skills current

- The repo is the truth. When a skill disagrees with the code, follow the code
  and fix the skill in the same change.
- When you rename, move or change a file, function, message or command, run
  `grep -rn '<name>' .agents/skills AGENTS.md README.md` and update what it finds
  in the same change.
- Add to a skill only what an agent got wrong or couldn't find. Prefer the
  command that shows a value over the value itself. Keep each fact in one
  skill and link to it from the others; put detail in `references/`.
- After editing skills, `AGENTS.md` or `README.md`, run `npm run check:skills`.
  It reports missing files, broken links, unknown skills, scripts, functions and
  error messages, and size budgets.
