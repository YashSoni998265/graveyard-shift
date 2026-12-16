# Graveyard Shift: design

> Copy this file into the new repo as `docs/design.md` on day 1. Tirion reads it before planning or building anything.

## What we are building

A team of AI agents that fixes SonarQube issues in a real TypeScript repo overnight, **but only where it has first proved that the repo's tests would catch a mistake there**.

It proves this with mutation testing (Stryker): it plants small bugs in the code an issue points at and checks whether the tests notice. Where they don't, it writes the missing tests first. Where it can't make the tests strong enough, it refuses to touch the code. Nothing merges until SonarQube passes it. A person merges to `main` in the morning.

- **Tagline:** "It breaks your code before it's allowed to fix it."
- **Built with:** Tirion (Sonar's coding agent) writes every code change, both while we build this project and at night.
- **Runs on:** Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`). **Never install anything from the `@omega` npm scope.**
- **Language:** TypeScript on Node.js 22.18+, tested with Vitest. Coverage goes to SonarQube Cloud through CI, and the quality gate must pass on `main`.

## The input (what a team gives it)

1. A GitHub repo (TypeScript or JavaScript, with tests). It may be a monorepo: the settings name the package folder.
2. The same repo analysed by SonarQube Cloud. Its open issues are the to-do list.
3. A settings file, `graveyard.yml`, in our repo or passed with `--config`:

```yaml
repo: github.com/OWNER/NAME          # the target (we use our own forks)
package_path: packages/loot-core     # '.' for a single-package repo
install_command: yarn install        # how to install dependencies
test_command: yarn vitest --run      # how to run the tests
test_runner: vitest                  # vitest | jest (decides the Stryker runner)
sonarqube_project: OWNER_NAME
base_branch: main
work_branch: night-shift             # the crew merges only into this branch
allowed_paths: [src/]
issue_types: [MAINTAINABILITY, RELIABILITY]   # never SECURITY: those go to a person
max_fix_prs_per_night: 5
max_lines_changed_per_fix: 120
budget_usd: 15
stop_at: "07:00"
min_hours: 6                         # never stop before this
report: { discord_webhook_env: DISCORD_WEBHOOK_URL }
dry_run: false                       # true = only report what it would do
models:
  writer: claude-sonnet-5-5          # Tirion's model at night
  scout: claude-haiku-5-5
  gatekeeper: claude-haiku-5-5
  prover: claude-sonnet-5-5
  reporter: claude-opus-5-5
```

4. Secrets in `.env` (never committed; `.env.example` lists the names): `ANTHROPIC_API_KEY`, `GITHUB_TOKEN` (a fine-grained token for the target repo only), `SONAR_TOKEN`, `TIRION_VORTEX_TOKEN`, `TIRION_VORTEX_CLOUD`, `TIRION_VORTEX_ORGANIZATION`, `TIRION_VORTEX_PROJECT`, `DISCORD_WEBHOOK_URL`, `FI_API_KEY`, `FI_SECRET_KEY`.

## Commands

| Command | What it does |
| --- | --- |
| `npm run night` | Runs (or resumes) tonight's shift using `graveyard.yml` |
| `npm run shift` | What a person starts before bed: runs `night` under a small supervisor that keeps the Mac awake (`caffeinate -dimu`) and restarts it automatically after a crash (with a short wait and a log line), so a crash at 3 AM resumes without anyone touching it. Stops when `night` ends normally |
| `npm run night -- --dry-run` | Plans and reports only: no pull requests, no merges |
| `npm run night -- --practice` | Runs on `practice/`, a small repo inside this repo; skips GitHub and SonarQube and says so in the log; logs to `runs/practice/` |
| `npm run night -- --drill` | Pauses after a completed step with a 30-second countdown so a person can kill the process (the pull-the-plug test) |
| `npm run board` | Serves the Night Board (a read-only page) on localhost |
| `npm run report` | Re-renders the morning report from a finished night's records |

## The crew: roles and handoffs

| Role | Kind | Job | Hands to |
| --- | --- | --- | --- |
| **Scout** | Omega agent | Reads SonarQube (open issues with text ranges, plus `coverage` and `cognitive_complexity` per file); ranks tonight's issues (risky code first); skips files that have open pull requests by people; says in one line why each issue matters | Breaker |
| **Breaker** | Tool (Stryker) | Runs Stryker on the issue's file, mutating only the issue's line range (incremental mode); returns caught and surviving mutants | Scout or Writer |
| **Writer** | Tirion, run headless | Task A, "strengthen tests": write tests that catch these surviving mutants; edit test files only. Task B, "fix the issue": fix this SonarQube issue, change only this file, keep behaviour identical. Vortex is on for both | Prover |
| **Prover** | Omega agent with check tools | For A: only test files changed; new tests pass 5 runs in a row; each test fails when its mutant is put back; full suite passes. For B: only the allowed file changed; full suite passes; every mutant in the changed range is still caught; the SonarQube issue is gone. On failure, hands back to the Writer with reasons (at most 2 retries, same Tirion session via `--resume`) | Gatekeeper, or back to Writer |
| **Gatekeeper** | Omega agent with git, gh and SonarQube tools | Commits on a branch with a fixed name, opens a small PR into `night-shift` (only if none exists) and turns on auto-merge (`gh pr merge --auto`). Branch protection requires the SonarQube check and CI. If SonarQube fails, the issues go back to the Writer. Never touches `main` | Next issue |
| **Reporter** | Omega agent | At the end: writes the morning report from the run's records only, checks every number against the log, and posts it to Discord | — |

**The rule (enforced in code, not in prompts):** Task B (fix) may only start when **every mutant in the issue's range is caught**, apart from mutants a person has approved as harmless. The start-fix tool checks this and refuses otherwise. The merge tool refuses anything SonarQube hasn't passed. The Writer's changes are rejected when they touch files outside what the task allows.

**When it can't:** after 2 tries an issue returns `{ status: "gave_up", reason }`. Possibly-harmless mutants become **approval requests for the morning** (Omega approval inbox), never applied automatically.

## How it must use Omega (this is what the Future AGI judges score)

1. One night is an Omega workflow that loops over issues with `mapStep` (`maxConcurrency: 1`). **An issue must never fail the workflow**; it returns `gave_up` instead (a failing item stops the rest).
2. Progress is saved with Omega's own checkpointer: `createWorkflowCheckpointer` with a `SqliteWorkflowRunStore`, run through `app.runWorkflow(night, input, { threadId, checkpointer })`. Running the same command again resumes the stopped run. The thread id is saved in `state/current-night.json`, not derived from the date.
3. Step outputs hold only small values (paths, ids, counts), because every checkpoint stores the full state.
4. Every outside action (push, open PR, merge, post to Discord) saves its intent with a fixed id first, and after a restart checks GitHub's real state before acting (the durable-task journal pattern, `runOmegaDurableTaskEpoch`, cookbook recipe 42). Nothing is ever done twice.
5. Tirion runs through `CommandSubagentRunner`/`SubagentSupervisor` (recipe 52):
   - a timeout of at least 15 minutes (the default of 120 seconds is too short);
   - the provider key passed with `secretEnv`;
   - the exit code read directly (75 means connection lost and is retried once; 143 means timed out).
6. On startup: take a single-instance lock, kill leftover processes tagged `_OMEGA_SBX_REAP_ID`, and reset the work folder. Work folders live outside `$TMPDIR`.
7. Watch mode: if the work or the budget runs out before `stop_at`, check upstream and SonarQube every 15 minutes with no model calls, and log each check. **Never stop before `min_hours`.**
8. Spending cap with `spendBudget` (recipe 9). Traces go to Future AGI when `FI_API_KEY` and `FI_SECRET_KEY` are set.
9. Each agent has its own model (see `models:` above).

## How it must use Tirion and SonarQube (what the Sonar judges score)

- Night-time Tirion call: `tirion --prompt @task.md --cd <worktree> --format jsonl --timeout 900 --prompt-permission-mode fail-on-ask`, with the Vortex environment variables set. Run `tirion vortex status` before each task, and stop it if Vortex isn't ready. Save the session id and cost from the final JSON event; log every Vortex row.
- SonarQube Web API (token from `SONAR_TOKEN`):
  - open issues: `api/issues/search` with `componentKeys`, `resolved=false` and the allowed types;
  - measures: `api/measures/component_tree` with `metricKeys=coverage,cognitive_complexity`;
  - PR gate: `api/qualitygates/project_status?projectKey=…&pullRequest=…`, for the PR's current head commit.
- **Never import mutation results into this repo's own SonarQube project.** The target fork's CI imports surviving mutants on the changed files (Stryker's SonarQube converter, `sonar.externalIssuesReportPaths`), so a fix that adds untested logic fails SonarQube's gate.

## Outputs

- `runs/<date>/night.log`: plain lines, `HH:MM  role  message`, including `picked up again: …` and `finished steps redone: N` after a resume.
- `runs/<date>/events.jsonl`: one event per line, for machines and the Night Board.
- `runs/<date>/morning-report.md`, also posted to Discord. The order is:
  1. a headline with three numbers;
  2. **what went wrong**;
  3. what was done (each item links to its PR and proof);
  4. what needs a person;
  5. the cost.

  Every number is checked against the log. The SonarQube gate status sits next to its commit SHA.
- The Night Board (`npm run board`): a read-only page reading `events.jsonl`. It shows the five roles (the active one highlighted), the current issue, counters, the log tail, an "OFFLINE since …" banner when the heartbeat stops, and a SonarQube issue chart. After the night it is the one-page dashboard of the night.

## Safety (what makes a real team trust it)

Test-only changes for task A. Small PRs (at most 10 tests, or one issue each). No pushes to `main`. No security issues. Allowed paths only. A cap on lines changed. Budget and stop time. A pause switch (a GitHub label `graveyard:pause` or a `STOP` file, checked before each step). Secrets never reach the AI (sandbox with `inheritEnv: false`). gitleaks runs in CI.

## Project structure (suggested)

```
src/config.ts          load and validate graveyard.yml
src/night.ts           the Omega workflow (plan → mapStep(issues) → report)
src/roles/scout.ts     breaker.ts  writer.ts  prover.ts  gatekeeper.ts  reporter.ts
src/tools/sonarqube.ts  stryker.ts  git.ts  github.ts  tirion.ts  tests.ts
src/state/             lock, thread id, cleanup
src/log.ts             night.log + events.jsonl
src/board/             the Night Board (static page + tiny server)
practice/              a small TypeScript repo with known weak tests (for --practice)
runs/                  logs and reports (committed; no secrets)
docs/design.md         this file
```

## Not building

A web app beyond the Night Board; languages other than TypeScript and JavaScript; Slack or email; pull requests to real upstream projects; a replay mode.
