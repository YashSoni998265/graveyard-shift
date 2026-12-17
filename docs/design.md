# Graveyard Shift: design

> Tirion reads this file (`docs/design.md` in the repo) before planning or building anything. Updated on 17 Dec 2026 for the event's final rules, SonarQube Cloud's Free plan and Sonar's guidance on Vortex.

## What we are building

A team of AI agents that fixes SonarQube issues in a real TypeScript repo overnight, **but only where it has first proved that the repo's tests would catch a mistake there**.

It proves this with mutation testing (Stryker): it plants small bugs in the code an issue points at and checks whether the tests notice. Where they don't, it writes the missing tests first. Where it can't make the tests strong enough, it refuses to touch the code. Every change goes up as a small pull request that SonarQube checks. **The crew never merges anything; a person merges in the morning.**

- **Tagline:** "It breaks your code before it's allowed to fix it."
- **Built with:** Tirion (Sonar's coding agent) writes every code change, both while we build this project and at night.
- **Runs on:** Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`). **Never install anything from the `@omega` npm scope.**
- **Language:** TypeScript on Node.js 22.18+, tested with Vitest. Coverage goes to SonarQube Cloud through CI, and the quality gate must pass on `main`.

## What sets us apart (priorities when making choices)

Other teams will reach "Tirion writes the change, SonarQube gates it". We win on what they'll miss:

1. **Proof before change.** Planted bugs show the tests would catch a mistake *before* any code is touched. Others trust "the tests passed".
2. **SonarQube can't be gamed.**
   - The crew's SonarQube tools are read-only: no tool to mark issues as accepted or false positive.
   - The fork's CI feeds surviving planted bugs on changed lines into SonarQube, so new untested logic fails the gate.
3. **Real repos and real backlogs.** It runs on several public open-source projects and onboards a new repo in minutes. There's a results table with a row per repo.
4. **Never merges.** Small PRs, one per file, each with its proof and a "check it yourself in 30 seconds" command. A person merges.
5. **Unbreakable nights.**
   - A supervisor restarts the crew after a crash.
   - Checkpoints let it resume without redoing work.
   - Outside actions are checked against GitHub's real state before being repeated.
   - A judge can run the pull-the-plug test in 10 minutes in practice mode.
6. **Measured, not claimed.** Every number in the report comes from the log: planted bugs caught before and after, SonarQube issues closed, **Tirion's own cost savings**, and the cost per PR.
7. **The best morning report:** clear, useful, honest first, and fun. Three formats: Discord, the Night Board and a voice note.

## The input (what a team gives it)

1. A GitHub repo (TypeScript or JavaScript, with tests). It may be a monorepo: the settings name the package folder.
2. The same repo analysed by SonarQube Cloud. Its open issues are the to-do list.
3. A settings file, `graveyard.yml`, in our repo or passed with `--config`:

```yaml
repo: github.com/OWNER/NAME          # the target (we use our own forks)
package_path: packages/loot-core     # '.' for a single-package repo
install_command: yarn install
test_command: yarn vitest --run
test_runner: vitest                  # vitest | jest (decides the Stryker runner)
sonarqube_project: OWNER_NAME
base_branch: master                  # the target's main branch; PRs go here (Free plan only checks PRs into it)
allowed_paths: [src/]
issue_types: [MAINTAINABILITY, RELIABILITY]   # never SECURITY: those go to a person
max_prs_per_night: 8                 # one PR per file
max_lines_changed_per_fix: 120
budget_usd: 15
stop_at: "06:55"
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

4. Secrets in `.env` (never committed; `.env.example` lists the names):
   - `ANTHROPIC_API_KEY`;
   - `GITHUB_TOKEN` (fine-grained, for the target repo only);
   - `SONARQUBE_TOKEN` (a SonarQube **user** token, for SonarQube's Web API and its MCP server);
   - `DISCORD_WEBHOOK_URL`;
   - `FI_API_KEY` and `FI_SECRET_KEY`.

   **No `TIRION_VORTEX_*` variables:** Vortex is a paid add-on and is off for this project.

## Commands

| Command | What it does |
| --- | --- |
| `npm run shift` | What a person starts before bed: runs `night` under a small supervisor that keeps the Mac awake (`caffeinate -dimu`) and restarts it automatically after a crash, with a short wait and a log line |
| `npm run night` | Runs (or resumes) tonight's shift using `graveyard.yml` |
| `npm run night -- --dry-run` | Plans and reports only: no pull requests |
| `npm run night -- --practice` | Runs on `practice/`, a small repo inside this repo; skips GitHub and SonarQube and says so in the log; logs to `runs/practice/` |
| `npm run night -- --drill` | Pauses after a completed step with a 30-second countdown so a person can kill the process (the pull-the-plug test) |
| `npm run board` | Serves the Night Board (a read-only page) on localhost |
| `npm run report` | Re-renders the morning report from a finished night's records |
| `npm run onboard -- <github repo>` | Forks a repo, writes its `graveyard.yml` and its CI workflow, and prints the remaining manual steps (importing it into SonarQube) |

## The crew: roles and handoffs

| Role | Kind | Job | Hands to |
| --- | --- | --- | --- |
| **Scout** | Omega agent | Reads SonarQube (open issues with text ranges; coverage and complexity per file); ranks tonight's files (risky code first); skips files that open PRs by people already touch; groups each file's issues into one job; says in one line why each matters | Breaker |
| **Breaker** | Tool (Stryker) | Runs Stryker on the file, mutating only the issues' line ranges (incremental mode); returns caught and surviving mutants | Scout or Writer |
| **Writer** | Tirion, run headless, with SonarQube's MCP tools | Task A, "strengthen tests": write tests that catch the surviving mutants; edit test files only. Task B, "fix the issues": fix this file's SonarQube issues, change only this file, keep behaviour identical. **Before finishing either task, it checks every changed file with SonarQube's `analyze_code_snippet` tool, reads the rule (`show_rule`) for anything found, and fixes it** | Prover |
| **Prover** | Omega agent with check tools | For A: only test files changed; new tests pass 5 runs in a row; each test fails when its mutant is put back; full suite passes. For B: only the allowed file changed; full suite passes; every mutant in the changed ranges is still caught; the SonarQube issues are gone. On failure, hands back to the Writer with reasons (at most 2 retries, same Tirion session via `--resume`) | Gatekeeper, or back to Writer |
| **Gatekeeper** | Omega agent with git, gh and SonarQube tools | Commits on a branch with a fixed name (commit 1: the tests; commit 2: the fix), opens **one PR per file into the target's main branch** (only if none exists), waits for CI and **SonarQube's quality gate on that PR**, and hands SonarQube's findings back to the Writer if it fails. When green, it labels the PR `graveyard:ready` for the morning. **It never merges** | Next file |
| **Reporter** | Omega agent | At the end: writes the morning report from the run's records only, checks every number against the log, and posts it to Discord | — |

**The rule (enforced in code, not in prompts):** task B (fix) may only start when **every mutant in the issue's range is caught**, apart from mutants a person has approved as harmless. The start-fix tool checks this and refuses otherwise. The Writer's changes are rejected when they touch files outside what the task allows.

**When it can't:** after 2 tries a file returns `{ status: "gave_up", reason }`. Possibly-harmless mutants become **approval requests for the morning** (Omega approval inbox), never applied automatically.

## How it must use Omega (scored by Future AGI; "Best use of Omega" is picked from this)

1. One night is an Omega workflow that loops over files with `mapStep` (`maxConcurrency: 1`). **A file must never fail the workflow**; it returns `gave_up` instead (a failing item stops the rest).
2. Progress is saved with Omega's own checkpointer: `createWorkflowCheckpointer` with a `SqliteWorkflowRunStore`, run through `app.runWorkflow(night, input, { threadId, checkpointer })`. Running the same command again resumes the stopped run. The thread id is saved in `state/current-night.json`, not derived from the date.
3. Step outputs hold only small values (paths, ids, counts), because every checkpoint stores the full state.
4. Every outside action (push, open PR, label, post to Discord) saves its intent with a fixed id first, and after a restart checks GitHub's real state before acting (the durable-task journal pattern, `runOmegaDurableTaskEpoch`, cookbook recipe 42). Nothing is ever done twice.
5. Tirion runs through `CommandSubagentRunner`/`SubagentSupervisor` (recipe 52):
   - a timeout of at least 15 minutes (the default of 120 seconds is too short);
   - the provider key passed with `secretEnv`;
   - the exit code read directly (75 means connection lost and is retried once; 143 means timed out).
6. On startup: take a single-instance lock, kill leftover processes tagged `_OMEGA_SBX_REAP_ID`, and reset the work folder. Work folders live outside `$TMPDIR`.
7. Watch mode: if the work or the budget runs out before `stop_at`, check upstream and SonarQube every 15 minutes with no model calls, and log each check. **Never stop before `min_hours`.**
8. Spending cap with `spendBudget` (recipe 9). Possibly-harmless mutants go to Omega's durable approval inbox (recipe 13). Each agent has its own model. Traces go to Future AGI when `FI_API_KEY` and `FI_SECRET_KEY` are set.

## How it must use Tirion and SonarQube (scored by Sonar; "Best use of Tirion" is picked from this)

- **Vortex is not available** (a paid add-on; Sonar confirmed it won't be enabled for the hackathon). Tirion uses **SonarQube's MCP server** instead, which is included in the Free plan.
- **Unattended runs** use a separate server added to Tirion's User settings, following Sonar's guidance in tirioncode/tirion discussion #4:
  - its name is `sonarqube_ci`, at `https://api.sonarcloud.io/mcp`, with the header `SONARQUBE_ORG=yashsoni998265`;
  - it authenticates with the token in `SONARQUBE_TOKEN`, and is `required`;
  - only read tools are enabled, each with a matching `MCP(mcp__sonarqube_ci__<tool>)` allow rule;
  - **never enable `change_sonar_issue_status` or `change_security_hotspot_status`.**

  Runs use `--prompt-permission-mode fail-on-ask` and no `--mcp-config`.
- Night-time Tirion call: `tirion --prompt @task.md --cd <worktree> --format jsonl --timeout 900 --prompt-permission-mode fail-on-ask`. Save the session id, cost and cost savings from the final JSON event; log every SonarQube tool call and finding.
- SonarQube Web API (token from `SONARQUBE_TOKEN`):
  - open issues: `api/issues/search`;
  - measures: `api/measures/component_tree` with `metricKeys=coverage,cognitive_complexity`;
  - PR gate: `api/qualitygates/project_status?projectKey=…&pullRequest=…`, for the PR's current head commit.
- **The Free plan analyses the main branch and PRs that target it.** So the crew's PRs target the target repo's main branch.
- **Never import mutation results into this repo's own SonarQube project.** The target fork's CI imports surviving mutants on the changed files (Stryker's SonarQube converter, `sonar.externalIssuesReportPaths`), so a fix that adds untested logic fails SonarQube's gate.
- **Tirion's cost savings:** record what Tirion reports it saved, per run and per night, and show the total in the report.

## Outputs

- `runs/<date>/night.log`: plain lines, `HH:MM  role  message`, including `picked up again: …` and `finished steps redone: N` after a resume.
- `runs/<date>/events.jsonl`: one event per line, for machines and the Night Board.
- `runs/<date>/morning-report.md`, also posted to Discord. The order is:
  1. a headline with three numbers;
  2. **what went wrong**;
  3. what was done (each PR with its proof, its SonarQube gate status and its commit SHA);
  4. what needs a person (the PRs to merge, approvals, refused files);
  5. suggestions;
  6. cost and Tirion's savings.

  Every number is checked against the log.
- The Night Board (`npm run board`): a read-only page reading `events.jsonl`. It shows the five roles (the active one highlighted), the current file, counters, the log tail, an "OFFLINE since …" banner when the heartbeat stops, and a SonarQube issue chart. After the night it is the one-page dashboard of the night.

## Safety (what makes a real team trust it)

- Test-only changes for task A; one small PR per file.
- **It never merges.** No pushes to the main branch. No security issues.
- Allowed paths only, a cap on lines changed, a budget and a stop time.
- A pause switch: a GitHub label `graveyard:pause` or a `STOP` file, checked before each step.
- Read-only SonarQube tools.
- Secrets never reach the AI (sandbox with `inheritEnv: false`). gitleaks runs in CI.

## Project structure (suggested)

```
src/config.ts          load and validate graveyard.yml
src/night.ts           the Omega workflow (plan → mapStep(files) → report)
src/shift.ts           the supervisor (caffeinate + restart after a crash)
src/roles/scout.ts     breaker.ts  writer.ts  prover.ts  gatekeeper.ts  reporter.ts
src/tools/sonarqube.ts  stryker.ts  git.ts  github.ts  tirion.ts  tests.ts
src/state/             lock, thread id, cleanup
src/log.ts             night.log + events.jsonl
src/board/             the Night Board (static page + tiny server)
src/onboard.ts         onboarding a new repo
practice/              a small TypeScript repo with known weak tests (for --practice)
runs/                  logs and reports (committed; no secrets)
docs/design.md         this file
```

## Not building

A web app beyond the Night Board; languages other than TypeScript and JavaScript; Slack or email; pull requests to real upstream projects; a replay mode; Vortex.
