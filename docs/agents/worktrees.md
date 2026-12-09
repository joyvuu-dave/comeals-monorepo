# Parallel agents and worktrees

Several agent sessions (Claude Code, Codex, Gemini CLI or another tool)
can work on this repo at the same time. Each one
works in its own git worktree, so they never see each other's edits. This
doc is the full rulebook; the short version lives in AGENTS.md.

## The model

1. **The main checkout (`comeals-monorepo`) belongs to the human.** An
   agent asked to change code starts with `bin/agent-worktree <task-name>`
   and works in the worktree it creates: `.claude/worktrees/<task-name>`,
   on branch `agent/<task-name>`, made from `main`.
2. **Every shared resource is either namespaced per worktree or guarded
   by a check that stops with a clear message.** Files are isolated by
   the worktree itself. Services are handled one by one — see the table.
3. **The result of a task is a branch with passing CI, a report, and a
   question.** The agent pushes the branch, opens a pull request, and
   waits for CI before asking. The agent merges to `main` only after the
   human reads the report and says yes.

`.gitignore` ignores `.claude/*`, so worktrees inside `.claude/worktrees/`
do not make `git status` dirty in the main checkout. ESLint
(`eslint.config.js`, `".claude/**"`) and Sorbet (`sorbet/config`,
`--ignore=.claude/`) also leave `.claude/` out. ESLint does not read
`.gitignore` and Sorbet scans `.`, so without those two ignore lines
running either tool in the main checkout reads every nested worktree and
fails (#318). Both ignore entries match paths relative to the current
root, so running ESLint or Sorbet inside `.claude/worktrees/<name>` still
checks every real file of that worktree.

## Shared resources

| Resource                    | Handling                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files                       | Isolated by the worktree. Nothing to do.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Test database               | **Namespaced.** The worktree's `.env` sets `TEST_DB_SUFFIX`; `config/database.yml` appends it, so tests there use `comeals_test<suffix>`. RSpec, rake, and `bin/check` all read it through dotenv. Every valid builder or Foreman run name produces a unique PostgreSQL-safe suffix that keeps even `comeals_test<suffix>_throwaway` within 63 bytes. Parallel test runs are safe.                                                                                                                                                                                                                                            |
| PostgreSQL server           | **Shared, with one setting changed for it.** Every worktree's databases are on the one local server. Each database has its own rows and locks, but one wait covers the whole server: a `DEFERRABLE` read waits until every `SERIALIZABLE` read-write transaction has finished, in every database. One worktree's test run made another's balance refresh wait past the 10 s statement timeout that way. So the test environment leaves `DEFERRABLE` out of `SnapshotRead` (`config/environments/test.rb`); production keeps it.                                                                                               |
| Dev server, ports 3000/3036 | **Guarded.** `bin/dev` kills a leftover server only if it was started from the same directory. A server from another worktree gets a message: leave it alone, work from tests.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Test-server ports           | **Namespaced** (#65). The worktree's `.env` sets `TEST_PORT_INTEGRATION`, `TEST_PORT_E2E`, and `TEST_PORT_ADMIN_E2E` — one block of three from 21000–21999, picked by a hash of the task name and checked against every linked worktree's `.env` (from `git worktree list --porcelain`) under a kernel lock so two setups at the same moment cannot pick the same block. If any linked worktree's `.env` cannot be read, setup refuses and changes nothing. `bin/test-integration`, both Playwright configs (`tests/helpers/ports.js`), and `tests/admin/env.sh` all read them. The main checkout and CI keep 3001/3037/3038. |
| Development database        | **Policy.** Worktrees never migrate or write `comeals_development`. New migrations run against the worktree's test database only (`RAILS_ENV=test bin/rails db:migrate`). `bin/check` knows: in a worktree its migration check looks at the test database. `bin/tapioca dsl` boots development and would refuse while a migration is pending there, so in a worktree the wrapper points it at the test database itself (docs/sorbet.md).                                                                                                                                                                                      |
| Admin e2e database          | **Namespaced.** `tests/admin/env.sh` appends `TEST_DB_SUFFIX`, so a worktree's admin suite uses `comeals_admin_e2e<suffix>`. (It used to share one database, serialized by the fixed port 3038; per-worktree ports removed that serialization, so the database is namespaced like the test database.)                                                                                                                                                                                                                                                                                                                         |

So: every suite — linters, RSpec, Vitest, and the browser suites — runs
in any number of worktrees at once. The port guards stay as the last
defense (`bin/test-integration` refuses a taken port,
`reuseExistingServer: false` stops with an error), but with each worktree on
its own block they should fire only when something is truly wrong: a
leftover server from a crashed run, or two checkouts sharing one `.env`.

## Foreman

Foreman runs use the same `.claude/worktrees/` folder:

- **Builder run:** create the worktree with `bin/agent-worktree <name>`
  from the main checkout, then start Foreman with
  `foreman start <run> --worktree .claude/worktrees/<name>`. Merge with
  `bin/agent-merge <name>` when done.
- **Check run:** start Foreman with
  `foreman start <run> --new-worktree --from <base> --setup "bin/agent-worktree --setup"`.
  Foreman creates `.claude/worktrees/<run>` on branch `foreman/<run>`,
  and `bin/agent-worktree --setup` writes `.env`, installs gems and node
  packages, and prepares the test database. Running `--setup` a second
  time changes nothing.
- **Clean up a check run:** run `foreman archive <run> --keep-worktree`,
  then run `bin/agent-worktree-done --check-run <run>` from the main
  checkout. That drops the run's test databases, removes
  `.claude/worktrees/<run>` with `git worktree remove --force`, and
  deletes `foreman/<run>` with `git branch -d` (keeping the branch if it
  has commits `main` lacks). Three checks protect other worktrees and
  folders: `--check-run` refuses any name that does not end in `-check` or
  `-review`; whenever git lists a worktree at `.claude/worktrees/<run>`
  (whether its folder is still on disk or was removed outside git), it
  refuses unless that entry is on branch `foreman/<run>` (any other branch
  or a detached HEAD is refused); and when `.claude/worktrees/<run>`
  exists on disk but git does not list a worktree there, it refuses and
  leaves the folder alone. A builder worktree is on `agent/<name>`, so
  `--check-run` refuses to remove it or drop its databases even if its
  name ends in `-check` or `-review`. Both cleanup modes also refuse
  before changing anything if the main checkout or another worktree uses
  the same `TEST_DB_SUFFIX` in its `.env`, if any `.env` file the script
  must read cannot be read, or if `TEST_DB_SUFFIX` is empty or invalid.

## What an agent does when a guard fires

Do not kill the other session's processes. Run what still runs — RSpec,
Vitest, the linters — and say in the final report which suites could not
run and why, and which port was taken. The human decides what holds the
port and what runs next.

## If tests fail on code you did not touch

Another worktree's changes cannot be in your worktree. The failure comes
from your branch's base or your own edits. Rebase on `main`, rerun,
and only then investigate. Never "fix" someone else's code to make your
suite pass — if a rebase brings in a real conflict with your work, report
it.

## Finishing a task

1. Rebase on `main`. If the rebase conflicts in shared files
   (`Gemfile.lock`, `db/structure.sql`, factories, shared CSS), stop and
   report the conflict; do not resolve it yourself.
2. Run `bin/check` in the worktree. Commit.
3. Push the branch (`git push -u origin agent/<task-name>`), open a pull
   request (`gh pr create --fill`), and wait for CI to pass
   (`gh pr checks --watch`). Wait before asking the human, so a yes
   merges right away.
4. Report, in this order:
   - what changed and why, in a few sentences;
   - the branch name (`agent/<task-name>`), the pull request, and which
     suites could not run;
   - how to view the diff (`git diff main..agent/<task-name>` from the
     main checkout);
   - how to try the change locally, if there is something to try;
   - then ask: "Say **merge it** and I'll merge to main, push, and clean
     up."
5. Wait. Do not merge to `main` without the human's explicit yes in this
   conversation. A yes given for one branch covers only that branch.

On that yes, the agent runs, from the main checkout:

```bash
bin/agent-merge <task-name>
```

That one script does the whole merge: verifies that `agent/<task-name>`
is pushed and CI passed on its newest commit, fast-forward merges into
`main`, pushes `main` to GitHub, runs `bin/rails db:migrate` if the
branch added migrations (the migration is on `main` at that point, so
this is the same act as the human running it), runs
`bin/agent-worktree-done` (removes `.claude/worktrees/<task-name>`,
drops its test and admin-e2e databases), deletes the local branch, and
deletes `agent/<task-name>` on `origin` if it is there. Pushing goes to
GitHub only; deploys always go through `bin/deploy`, run by the human.

The script refuses, with a message saying what to do next, whenever
merging could lose work or skip CI:

- the main checkout is dirty, or not on `main`;
- `main` has local commits that origin does not — they may be unpushed
  on purpose, and `git push` would push them too;
- the branch is not a fast-forward of `main` — rebase it in its
  worktree, rerun `bin/check` there, push, wait for CI, and rerun the
  script;
- the branch is not pushed to `origin`, or `origin` has a different
  commit than the local branch;
- no `CI` workflow run exists for the branch's newest commit, the run has
  not ended, its conclusion is not `success`, or `gh` is missing, not
  signed in, or cannot reach GitHub.

A human can skip the CI check with `CI_CHECK=skip bin/agent-merge <task-name>`.
The script prints that it skipped the check. An agent uses `CI_CHECK=skip`
only when the human says so in plain words.

After a merge that ran a migration, the dump of the development database
can differ from the merged `db/structure.sql`. The development database
was built from squished SQL heredocs, so `pg_dump` prints its functions
on one line, and it can print a CHECK rule in another form that means
the same thing. The committed file comes from the test database. So the
script prints the diff and then puts back the merged file (#213). Read
the printed diff. If it is more than another form of the same SQL, stop
and report it.

The same migrate step runs annotaterb, which rewrites the schema comment
at the top of each model, spec and factory. It finds nothing to write
when the branch already carries its annotations, and `bin/check`'s
Annotations step makes sure of that: it runs annotaterb against the
worktree's test database and fails if a file changed.

It never rewrites history and never force-pushes. If local `main` is
only behind origin, it fast-forwards it first; that can only add commits
already on GitHub.

`bin/agent-worktree-done` (which the script calls, and which can also be
run alone for an abandoned task) refuses while the worktree has
uncommitted changes, and it always keeps the branch.

For the agent to run `bin/agent-merge` itself, the agent's tool must
allow the command. In Claude Code that is a permission rule, for example
`"Bash(bin/agent-merge *)"` in `.claude/settings.local.json`. Codex and
Gemini CLI have their own settings for which commands may run without
asking; allow this one command there. Allowing
this one script is deliberately narrower than allowing `git merge` and
`git push` in general: the script can only merge a fast-forward of an
`agent/` branch with passing CI, and the human's spoken "merge it" stays
the gate.

## Why this exists

Telling an agent "another agent is working over there, ignore it" does
not work. The agent sees files and a failing test suite, not intent, and
it will edit the other agent's code to make the suite pass. Isolation by
worktree removes the shared state instead of asking the model to ignore
it. The guards exist for the state that worktrees cannot split — ports
and the shared databases — and they fail with a sentence that tells the
agent what happened and what to do, which agents follow far more reliably
than a raw "address already in use" error.
