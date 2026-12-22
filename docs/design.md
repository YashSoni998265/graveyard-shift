# Graveyard Shift: design

> Tirion reads this file (`docs/design.md` in the repo) before planning or building anything. Updated on 17 Dec 2026 for the event's final rules, SonarQube Cloud's Free plan and Sonar's guidance on Vortex, again after the plan review, and again after the Omega spike (`docs/omega-notes.md`, which has the real import paths and what resume does). The build plan is in `docs/plan.md`, and **"Decisions after the plan review" near the end of this file overrides anything above it.**

## What we are building

A team of AI agents that fixes SonarQube issues in a real TypeScript repo overnight, **but only where it has first proved that the repo's tests would catch a mistake there**.

It proves this with mutation testing (Stryker): it plants small bugs in the code an issue points at and checks whether the tests notice. Where they don't, it writes the missing tests first. Where it can't make the tests strong enough, it refuses to touch the code. Every change goes up as a small pull request that SonarQube checks. **The crew never merges anything; a person merges in the morning.**

- **Tagline:** "It breaks your code before it's allowed to fix it."
- **Built with:** Tirion (Sonar's coding agent) writes every code change, both while we build this project and at night.
- **Runs on:** Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`). Every Omega API below is imported from `@future-agi/omega-core`. **Never install anything from the `@omega` npm scope** (the cookbook's `@omega/core` is the Omega monorepo's internal name).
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
format_command: npx prettier --write --ignore-unknown   # the project's own formatter, on the files each Writer run changed
env: {}                              # set for the tests and Stryker, locally and in the target's CI, e.g. { TZ: UTC }
sonarqube_project: OWNER_NAME
sonarqube_organization: owner        # SonarQube Cloud organization key; the target's CI scan needs it
base_branch: master                  # the target's main branch; PRs go here (Free plan only checks PRs into it)
allowed_paths: [src/]
excluded_paths: []                   # inside allowed_paths, left alone (code the tests do not reach)
issue_types: [MAINTAINABILITY, RELIABILITY]   # never SECURITY: those go to a person
max_prs_per_night: 8                 # one PR per file
max_lines_changed_per_fix: 120      # source lines in task B
max_test_lines_per_file: 300         # test lines in task A
budget_usd: 15
stop_at: "06:55"
min_hours: 6                         # the night ends at the later of stop_at and start + min_hours
report: { discord_webhook_env: DISCORD_WEBHOOK_URL }
dry_run: false                       # true = only report what it would do
# vitest: { projects: [main], exclude: [build/**] }   # optional: the Vitest tests the crew runs (tests, Stryker, target CI)
models:
  provider: claude_code              # the agents' way to their models: anthropic (the API) or claude_code (`claude -p`)
  writer: claude-sonnet-5-5          # Tirion's model at night
  scout: claude-haiku-5-5
  gatekeeper: claude-haiku-5-5
  prover: claude-sonnet-5-5
  reporter: claude-opus-5-5
```

4. Secrets in `.env` (never committed; `.env.example` lists the names):
   - `ANTHROPIC_API_KEY`, only when `models.provider` is `anthropic` (with `claude_code` the agents use this machine's Claude Code login, which preflight checks with `claude --version` and `claude auth status`);
   - `GITHUB_TOKEN` (fine-grained, for the target repo only);
   - `SONARQUBE_TOKEN` (a SonarQube **user** token, for SonarQube's Web API, used by our code only; Tirion keeps its own copy in its protected credential store);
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
| `npm run onboard -- <github repo> [--dry-run] [--package-path <folder>]` | Forks a repo with gh, finds its package manager, test runner and package folder, writes `targets/<name>.yml`, opens a pull request in the fork that adds its CI (`templates/target-ci.yml`), and prints the remaining manual steps (enable Actions, import it into SonarQube Cloud, switch off Automatic Analysis, add `SONAR_TOKEN`). `--dry-run` forks nothing and writes only into a temp folder |
| `npm run results` | Writes `runs/results.md`: one row per target repo, from every run folder's records |
| `npm run plug-test` | The pull-the-plug test for judges: a practice night with the CI tests' fakes (no API keys, no Tirion or SonarQube account), under 2 minutes; it pauses with a 30-second countdown for Ctrl+C, and the next start shows `picked up again` and `finished steps redone: 0` |

## The crew: roles and handoffs

| Role | Kind | Job | Hands to |
| --- | --- | --- | --- |
| **Scout** | Omega agent | Reads SonarQube (open issues with text ranges; coverage and complexity per file); ranks tonight's files (risky code first); skips files that open PRs by people already touch; groups each file's issues into one job; says in one line why each matters | Breaker |
| **Breaker** | Tool (Stryker) | Runs Stryker on the file, mutating only the issues' line ranges (`--mutate path:start-end`); returns caught and surviving mutants | Scout or Writer |
| **Writer** | Tirion, run headless, with SonarQube's MCP tools | Task A, "strengthen tests": write tests that catch the surviving mutants; edit test files only. Task B, "fix the issues": fix this file's SonarQube issues, change only this file, keep behaviour identical. **Before editing, it reads the issues it is fixing and each rule with its SonarQube tools (`search_sonar_issues_in_projects`, `show_rule`). When the PR's gate fails, it reads the PR's issues and gate with the same tools and fixes them** | Prover |
| **Prover** | Omega agent with check tools | For A: only test files changed; new tests pass 5 runs in a row; every mutant that survived before is now killed, and Stryker's `killedBy` names one of the new tests; full suite passes. For B: only the allowed file changed; full suite passes; every mutant in the changed ranges is still caught; the SonarQube issues are gone. For both, with a `format_command`: the changed files are formatted the project's way (the crew runs the project's own formatter after each Writer run; the Prover fails a file it still changes). On failure, hands back to the Writer with reasons (at most 2 retries, same Tirion session via `--resume`) | Gatekeeper, or back to Writer |
| **Gatekeeper** | Omega agent with git, gh and SonarQube tools | Commits on a branch with a fixed name (commit 1: the tests; commit 2: the fix), opens **one PR per file into the target's main branch** (only if none exists), waits for CI and **SonarQube's quality gate on that PR**, and hands SonarQube's findings back to the Writer if it fails. When green, it labels the PR `graveyard:ready` for the morning. **It never merges** | Next file |
| **Reporter** | Omega agent | At the end: writes the morning report from the run's records only, checks every number against the log, and posts it to Discord | — |

**The rule (enforced in code, not in prompts):** task B (fix) may only start when **every mutant in the issue's range is caught**, apart from mutants a person has approved as harmless. The start-fix tool checks this and refuses otherwise. The Writer's changes are rejected when they touch files outside what the task allows.

**When it can't:** after 2 tries a file returns `{ status: "gave_up", reason }`. Possibly-harmless mutants become **approval requests for the morning** (Omega approval inbox), never applied automatically.

## How it must use Omega (scored by Future AGI; "Best use of Omega" is picked from this)

1. One night is an Omega workflow that loops over files with `mapStep` (`maxConcurrency: 1`); each item runs a small child workflow whose one tool step is `fileJob`. **A file must never fail the workflow**; it returns `gave_up` instead. A failing item stops the rest, and running the thread again after a failed run starts a new run from the first file rather than resuming it.
2. Progress is saved with Omega's own checkpointer: `createWorkflowCheckpointer` with a `SqliteWorkflowRunStore` (opened with `await SqliteWorkflowRunStore.open(path)`), run through `app.runWorkflow(night, input, { threadId, checkpointer })` on the app `createOmega()` returns. Running the same command again after a crash resumes the stopped run under its own run id: mapStep items that finished are not run again, and the item that was in flight starts its tool step over. The resume is refused if the workflow graph changed in between, so the code must not change between a crash and the restart. The thread id is saved in `state/current-night.json`, not derived from the date.
3. Step outputs hold only small values (paths, ids, counts), because every checkpoint stores the full state: the input, every finished step's output and the full step records, which copy each output several times.
4. Every outside action (push, open PR, label, post to Discord) saves its intent with a fixed id first, and after a restart checks GitHub's real state before acting (the durable-task journal pattern, `runOmegaDurableTaskEpoch`, cookbook recipe 42). Nothing is ever done twice. The fixed id is the step's `idempotencyKey`: a step that threw cannot run again in the same epoch, so a retry uses a new epoch id, and the fixed keys make the actions that already succeeded replay in it.
5. Tirion runs through `CommandSubagentRunner`/`SubagentSupervisor` (recipe 52):
   - a timeout of at least 15 minutes (the default of 120 seconds is too short);
   - no keys passed: a `LocalSandbox` with `inheritEnv: false`, so Tirion gets only `PATH`, `HOME` and the temp variables (`secretEnv` is a sandbox option naming host variables to copy in, and it stays empty; decision 13);
   - the exit code read directly (75 means connection lost and is retried once; 143 means Tirion's own `--timeout` ended the run). The runner's own timeout is reported as `status: "timed_out"` with `timedOut: true` and exit code 1, not 143.
6. On startup: take a single-instance lock, kill leftover processes tagged `_OMEGA_SBX_REAP_ID`, and reset the work folder. Work folders live outside `$TMPDIR`.
7. Watch mode: if the work or the budget runs out before the night ends, check the night's open PRs (CI, gate, review comments) and upstream every 15 minutes with no model calls, and log each check. It never starts new files. **The night ends at the later of `stop_at` and start + `min_hours`.**
8. Spending cap with `spendBudget` (recipe 9): one ledger for the night (`createSpendBudgetLedger` plus `createSpendBudgetedModelProvider`), with a `priceTable` entry for each Claude model. It meters only Omega's own model calls, so Tirion's reported cost is added by our code and carried into the ledger as `initialSpend`. Possibly-harmless mutants go to Omega's durable approval inbox (recipe 13: `PermissionController` over a `FilePermissionStore`) as a gated `accept_mutant` call for each mutant key; a person approves it in the morning, and the grant covers that mutant on later nights. Omega's file stores are encrypted with the key in `~/.omega/store.key` (or `OMEGA_STORE_KEY`). Each agent has its own model. Traces go to Future AGI when `FI_API_KEY` and `FI_SECRET_KEY` are set.

## How it must use Tirion and SonarQube (scored by Sonar; "Best use of Tirion" is picked from this)

- **Vortex is not available** (a paid add-on; Sonar confirmed it won't be enabled for the hackathon). Tirion uses **SonarQube's MCP server** instead, which is included in the Free plan.
- **The SonarQube tools Tirion has** (checked on 17 Dec): Sonar's hosted SonarQube MCP Server (`https://api.sonarcloud.io/mcp`), saved in Tirion's User settings as a plain HTTP server named `sonarqube`:
  - the header `SONARQUBE_ORG=yashsoni998265`;
  - a SonarQube **user** token sent as `Authorization: Bearer …`, kept in Tirion's protected credential store (`tirion mcp secret set sonarqube --header Authorization`), so no token sits in the environment and the agent's commands can't read it.

  Tirion's built-in "Add SonarQube" server, which signs in through the Vortex connection, is turned off in every session while Vortex is unavailable, so we don't use it.

  The server offers read tools such as:
  - `search_sonar_issues_in_projects` (issues, also for one pull request);
  - `get_project_quality_gate_status` (also for one pull request);
  - `show_rule`, `list_pull_requests`, `get_component_measures`;
  - `get_file_coverage_details`, `search_files_by_coverage`, `get_duplications`.

  Its two write tools, `change_sonar_issue_status` and `change_security_hotspot_status`, are blocked (`blocked_tools`), so the agent is never offered them. That leaves 17 read tools, including `search_security_hotspots` and `show_security_hotspot`. **The hosted server has no `analyze_code_snippet`.** The SonarQube check is therefore SonarQube Cloud's own analysis of each pull request.
- **How Tirion works with SonarQube, by day and by night:**
  1. Tirion pushes a branch and opens a PR.
  2. CI runs the tests and SonarQube Cloud's scan.
  3. Tirion reads the PR's quality gate and issues with the tools above, and reads the rule behind each issue.
  4. It fixes them and pushes again, until the gate passes.

  Our code then checks the gate again itself. It never takes the agent's word for it.
- **Unattended runs** use the same `sonarqube` server, following Sonar's guidance in tirioncode/tirion discussion #4:
  - it stays in User settings and is `required = true`;
  - the allow rule is `MCP(mcp__sonarqube__*)`;
  - both write tools stay blocked.

  Runs use `--prompt-permission-mode fail-on-ask` and no `--mcp-config`, which ignores allow rules. Preflight runs `tirion mcp test sonarqube`.
- Night-time Tirion call: `tirion --prompt @task.md --cd <worktree> --format jsonl --timeout 900 --prompt-permission-mode fail-on-ask`. Hand-backs add `--resume <session id>`. Save the session id, cost and cost savings from the final JSON event; log every SonarQube tool call and finding.
- SonarQube Web API (token from `SONARQUBE_TOKEN`):
  - open issues: `api/issues/search`;
  - measures: `api/measures/component_tree` with `metricKeys=coverage,cognitive_complexity`;
  - PR gate: `api/qualitygates/project_status?projectKey=…&pullRequest=…`, for the PR's current head commit.
- **The Free plan analyses the main branch and PRs that target it.** So the crew's PRs target the target repo's main branch.
- **Never import mutation results into this repo's own SonarQube project.** The target fork's CI imports surviving mutants on the changed lines (our own small converter to SonarQube's generic external issues format, `sonar.externalIssuesReportPaths`), so a fix that adds untested logic fails SonarQube's gate.
- **Tirion's cost savings:** record what Tirion reports it saved, per run and per night, and show the total in the report. They exist without Vortex: on 17 Dec, `tirion savings` showed the planning session billed $0.43 and saved about $0.44.

## Outputs

- Each run has its own folder: `runs/<date>`, or `runs/<date>-<HHMM>` when an earlier run on the same date owns that one (its `run.json` names the owner). The first start saves it in `state/current-night.json`, so a restart writes into the same folder; no run writes into a folder another run owns.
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
- The Night Board (`npm run board`): a read-only page reading `events.jsonl`. It shows the six roles (the active one highlighted), the current file, counters, the log tail, an "OFFLINE since …" banner when the heartbeat stops, and a SonarQube issue chart. After the night it is the one-page dashboard of the night. See "The Night Board" in `docs/morning-report.md`.

## Safety (what makes a real team trust it)

- Test-only changes for task A; one small PR per file.
- **It never merges.** No pushes to the main branch. No security issues.
- Allowed paths only, a cap on lines changed, a budget and a stop time.
- A pause switch: the label `graveyard:pause` on the pinned "Night switch" issue in this repo, or a `STOP` file, checked before each step.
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
docs/plan.md           the build plan from the plan review
```

## Decisions after the plan review (17 Dec 2026)

These answer the 24 open points in `docs/plan.md` §6 (same numbers). They override anything above. **Build in the order of `docs/plan.md` §5**: the Omega spike comes right after the skeleton.

**Proof logic**

1. **No mutants in a range:** widen to the enclosing function. If there are still none, refuse the file ("nothing to prove") and list it under "needs a person". An empty range never counts as proven.
2. **What counts as caught:**
   - caught: Killed or Timeout;
   - not caught: Survived or NoCoverage;
   - CompileError and RuntimeError are invalid and count neither way (logged);
   - Ignored counts as not caught, and the diff guard rejects any new `Stryker disable` comment.
3. **Resume inside a file:** add the file journal (`src/state/file-journal.ts`). After each Writer run that passes the Prover, our code makes a local commit and journals its SHA. The spike confirmed it is needed: after a crash Omega skips the files that finished, but starts the file in flight over from the beginning of its tool step.
4. **Line ranges, not incremental mode:** `--mutate path:start-end` for each issue range. Incremental mode is only an optional speed-up.
5. **Linking tests to mutants:** use `coverageAnalysis: "perTest"` and the JSON report's `killedBy`. No hand-applied mutants.
6. **A fix that adds untested logic:**
   - one hand-back to Writer B with the surviving mutants ("make the fix add no untested logic");
   - if they still survive, revert the fix and return `gave_up`;
   - never ship a fix with surviving mutants.
7. **Mutant keys:** a hash of file path, enclosing function name, mutator, original text and replacement. Never line numbers or Stryker's ids.

**SonarQube**

8. **The gate for the head commit:**
   - the target's CI runs the scan with `sonar.qualitygate.wait=true`, so the CI check on the head SHA is green only if the gate passed for that commit;
   - the Gatekeeper waits for the checks on the PR's head SHA (`gh api repos/OWNER/NAME/commits/<sha>/check-runs`);
   - it then reads `api/qualitygates/project_status?pullRequest=` for the details.
9. **Hand-backs:** one budget of 2 hand-backs per file, shared by the Prover and the Gatekeeper. Fixes after the PR is open are new commits ("commit 3: address SonarQube findings"). Never force-push.
10. **SECURITY:** drop any issue with any SECURITY impact. Never touch security hotspots.
11. **The Stryker-to-SonarQube converter:**
    - it is our own, `src/tools/stryker-to-sonar.ts`, because there is no official one; the target's CI (`templates/target-ci.yml`, written into the target with `npm run target-ci`) runs a copy of it;
    - it writes SonarQube's generic external issues format;
    - it includes only surviving mutants on lines the PR changed, each with a RELIABILITY impact;
    - in the fork's CI, Stryker runs only on the changed files and ranges, for at most 10 minutes;
    - check on the first fork PR that these issues fail the gate.
12. **Practice mode:**
    - the Scout reads `practice/issues.json`, a saved SonarQube response;
    - there are no PRs and no gate;
    - Tirion can still read rules with `show_rule`, and the log says what was skipped.

**Secrets and Tirion**

13. **Secrets:**
    - Tirion keeps its own: the model key in its credential store (`tirion auth`) and the SonarQube token in its protected MCP credential store;
    - our runner passes Tirion no secrets (`inheritEnv: false`: PATH, HOME and the temp-directory variables only);
    - `GITHUB_TOKEN` never reaches Tirion; only our Gatekeeper code uses it.
14. **Tirion's savings exist without Vortex** (see above). Read them from each run's final JSON event, then from `tirion savings --scope workspace`. If neither has them, the report says "not reported".
15. **Timeouts:** Tirion gets `--timeout 900` and the runner 960 s. Hand-backs run `tirion --resume <session id> --prompt @handback.md …`.
16. **Preflight:** `tirion mcp test sonarqube` must pass, and `tirion permissions check mcp --target mcp__sonarqube__show_rule` must say allow. If either fails, the night stops before any model call and posts why.

**Time, control and scope**

17. **When the night ends:** at the later of `stop_at` and start + `min_hours`. `npm run shift` prints the real end time when it starts. We start by 00:30.
    - The first start saves the end in `state/current-night.json`; a restart keeps it. `--stop-at HH:MM` replaces `stop_at` for one run (a run by day); the minimum still holds.
    - Until the end the crew works: the fix files first, then (and during gate waits) the mutation survey, with watch mode alongside. Never padding: when nothing is left it says so and only watches. The report comes after the end.
    - `--only` is a short test run, not a night: it ends when its files are done. (docs/plan.md §7.)
18. **Watch mode** never starts new files. It re-checks open PRs and pending gates every 15 minutes, and logs each check. A failed gate goes back to Writer B within the file's hand-backs and the budget; a PR that turned green gets `graveyard:ready`.
19. **Pause:** add the label `graveyard:pause` to the pinned "Night switch" issue in this repo, or create a `STOP` file in the repo root.
20. **The work folder on resume:** reset it to the last journaled commit, never to the base. An interrupted Writer run is redone and logged as redone.
21. **Several repos in one night:**
    - `--config` can be repeated;
    - the Scout builds one ordered list of (repo, file) items with each repo's caps;
    - one mapStep and one thread id per night;
    - the report has one row per repo.
22. **The 30-second check:** the PR body names one caught mutant as a one-line edit ("change `>=` to `>` on line 42") and the one test command that then fails. No Stryker run.
23. **Voice note:** macOS `say`, converted to `.m4a` with `afconvert` and attached to the Discord post. On other systems it is skipped with a log line.
24. **Smaller points:**
    - `max_lines_changed_per_fix` counts task B's source lines only. Task A has `max_test_lines_per_file`.
    - The model ids `claude-opus-5-5`, `claude-sonnet-5-5` and `claude-haiku-5-5` are correct (checked with Tirion and Omega).
    - Each gate wait stops after 20 minutes. The PR is then marked "gate pending" and watch mode re-checks it.

## Not building

A web app beyond the Night Board; languages other than TypeScript and JavaScript; Slack or email; pull requests to real upstream projects; a replay mode; Vortex.
