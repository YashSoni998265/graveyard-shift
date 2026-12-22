# Graveyard Shift: the build plan

> Written by Tirion in the planning session on 17 Dec 2026, before any code. Its open points (§6) are answered in `docs/design.md` under "Decisions after the plan review", which wins where the two differ.
>
> **§1 is out of date.** That session saw no SonarQube tools because Tirion's built-in SonarQube server signs in through the Vortex connection, and Tirion turns it off in every session while Vortex is unavailable. It was replaced the same day with a plain HTTP server. Tirion now has the hosted server's read tools (no `analyze_code_snippet`; see the design).

I read all of `docs/design.md`. The repo has nothing else yet: just `LICENSE` and `docs/`. I couldn't check any of the Omega API names the design uses (`mapStep`, `createWorkflowCheckpointer`, `SqliteWorkflowRunStore`, `runOmegaDurableTaskEpoch`, `CommandSubagentRunner`, `spendBudget`, recipes 9/13/42/52), because no package is installed. The plan below takes the design's word for them, and the build order checks them first.

## 1. SonarQube tools in this session

**None.** I searched this session's full tool list (131 tools) for `sonar`, `mcp`, `analyze_code_snippet` and `issues`, and nothing matched. So I can't run `analyze_code_snippet`, `show_rule` or any other SonarQube tool here. The `sonarqube_ci` server the design describes lives in Tirion's User settings and is meant for the unattended night runs. It isn't connected to this interactive session. If it were connected, I'd expect only the read tools the design names (`analyze_code_snippet`, `show_rule`, issue and measure lookups), and never `change_sonar_issue_status` or `change_security_hotspot_status`.

## 2. Folder structure

```
graveyard.yml              settings for the current target
.env.example               secret names only
.github/workflows/ci.yml   our CI: vitest + coverage → SonarQube Cloud, gitleaks
templates/
  target-ci.yml            the fork's CI (tests, coverage, Stryker on changed files → sonar.externalIssuesReportPaths)
  stryker-to-sonar.ts      converts surviving mutants to SonarQube's generic issue format
prompts/
  task-a-tests.md          Writer prompt templates (filled into task.md per run)
  task-b-fix.md
  handback.md
src/
  config.ts                load and validate graveyard.yml and CLI flags
  cli.ts                   night | board | report | onboard entry points
  shift.ts                 supervisor: caffeinate, restart after a crash, backoff, log line
  night.ts                 the Omega workflow definition
  workflow/
    file-job.ts            one mapStep item: the whole per-file pipeline, never throws
    watch.ts               idle loop: no model calls, check every 15 min, respect min_hours
    clock.ts               stop_at / min_hours / budget window
  roles/
    scout.ts breaker.ts writer.ts prover.ts gatekeeper.ts reporter.ts
  guards/                  "enforced in code, not in prompts"
    start-fix.ts           refuses task B unless every mutant in the ranges is caught (or approved)
    diff-guard.ts          allowed files per task, allowed_paths, line cap
    pause.ts               STOP file / graveyard:pause
    security-filter.ts     drops anything with a SECURITY impact
  tools/
    sonarqube.ts           Web API: issues, measures, PR quality gate
    stryker.ts             line-range mutate runs, parse report, per-test kill map
    tests.ts               run suite, run N times, run with one mutant put back
    git.ts                 worktree, fixed branch names, commits
    github.ts              PRs, labels, CI status, real-state lookups
    tirion.ts              CommandSubagentRunner wrapper, JSONL parsing, session/cost/savings
    discord.ts  voice.ts
  state/
    lock.ts  thread.ts (state/current-night.json)  reaper.ts  workdir.ts
    journal.ts             durable intents for outside actions (recipe 42)
    file-journal.ts        per-file sub-stage progress (see risk 3)
    approvals.ts           possibly-harmless mutants → Omega approval inbox
    budget.ts              spendBudget wrapper, Tirion + agent costs
  log.ts                   night.log + events.jsonl (one writer, used by everyone)
  report/
    facts.ts               computes every number from events.jsonl
    render.ts              markdown / Discord / voice script; Reporter writes prose around fixed facts
  board/                   static page + tiny server reading events.jsonl
  onboard.ts
test/                      mirrors src/; Vitest
practice/                  small TS repo with known weak tests and known issues
runs/<date>/  runs/practice/   committed logs and reports
state/                     gitignored: SQLite run store, lock, current-night.json, journals
```

Work folders (worktrees) live outside both `$TMPDIR` and the repo, e.g. `~/.graveyard/work/<repo>`.

## 3. The Omega workflow

```
night(input) =
  step "preflight"  → { runDir, threadId }          (lock, reap, reset work folder, MCP/token check)
  step "scout"      → { planPath, fileIds[] }       (plan detail lives on disk)
  mapStep("files", fileIds, fileJob, { maxConcurrency: 1 })
                    → [{ fileId, status, prNumber?, reason? }]
  step "watch"      → { checks: n }                 (only if time is left before the window ends)
  step "report"     → { reportPath, posted: bool }
```

Resume: `app.runWorkflow(night, input, { threadId, checkpointer })`, with `threadId` read from `state/current-night.json`. That file is created on the first run of a night and cleared only after "report" finishes.

### fileJob (one item, wrapped so it can only return)

Every stage first checks the pause switch, the budget and the clock. Each stage writes its outputs to `runs/<date>/files/<fileId>/` and records completion in the file journal. The item's return value holds only a status and ids.

1. **Break #1.** Run Stryker with `--mutate file:start-end` for each issue range, and save `mutants-1.json`.
   - If nothing survives, go to step 3.
2. **Task A loop** (Writer A → Prover A, with at most 2 hand-backs on the same session via `--resume`).
   - The Prover checks: only test files changed; the new tests pass 5 runs in a row; each new test fails with its mutant put back; the full suite passes.
   - Then re-break. If mutants still survive, the possibly-harmless ones go to the approval inbox and the file returns `gave_up`.
3. **start-fix gate** (code, not a prompt). It refuses unless every mutant in range is caught or approved.
4. **Task B loop** (Writer B → Prover B, with at most 2 hand-backs).
   - The Prover checks: only the allowed file changed; the line cap holds; the full suite passes; Break #2 on the *new* changed ranges shows every mutant caught; the Sonar issues are gone.
   - Before finishing, the Writer runs `analyze_code_snippet` and `show_rule` itself, as the design requires.
5. **Gatekeeper.** Each outside action goes through the journal: record the intent with a fixed id, check GitHub's real state, then act.
   - The actions: commit 1 (tests), commit 2 (fix), push the fixed branch `graveyard/<fileId>`, open the PR if none exists, and wait for CI plus the SonarQube gate *for the head SHA*.
   - If the gate fails, the findings go to Writer B (this is a hand-back loop too, see risk 9).
   - If green, label the PR `graveyard:ready`. The file returns `pr_ready`.
6. **Any exception** turns into `{ status: "gave_up", reason }`.

### Checkpoints, three layers

1. Omega's checkpointer saves state at step boundaries, and per mapStep item if Omega supports that.
2. The file journal saves sub-stages inside an item, so a crash after a 15-minute Writer run doesn't redo it.
3. The durable-intent journal makes sure no outside action happens twice.

After a resume, the log shows `picked up again: …` and `finished steps redone: N`. `--drill` pauses after each completed sub-stage.

## 4. Modules and their responsibilities

- **config / clock:** validation, and computing the end time from `stop_at`, `min_hours` and `budget_usd`.
- **log:** the only writer of `night.log` and `events.jsonl`. Every module reports through it.
- **Scout:** issues plus measures → filter (types, allowed paths, no SECURITY impact, no files touched by people's open PRs) → rank (coverage, complexity) → group issues by file → a one-line reason each. A model writes only the reason line; the ranking is done in code.
- **Breaker:** a pure tool that returns caught/surviving counts with stable mutant keys.
- **Writer:** builds `task.md` from the prompts, runs Tirion through the runner (timeout ≥ 15 min, `secretEnv`), reads exit codes 75 and 143, and records the session id, cost, savings and every SonarQube tool call.
- **Prover:** only deterministic checks, plus an agent that writes the failure reasons handed back to the Writer.
- **Gatekeeper:** git/gh actions through the journal, and polling the gate.
- **Reporter:** `facts.ts` computes the numbers in code. The model writes the prose, and a checker rejects any number in the text that isn't in the facts.
- **guards / state / budget / approvals:** described in the folder structure above.

## 5. Build order

1. **Skeleton and our CI:** package.json (only `@future-agi/omega-*`, never `@omega`), tsconfig, Vitest with coverage, the SonarQube Cloud scan, gitleaks. That gets `main`'s gate green from day one.
2. **Omega spike:** a throwaway test that checks the APIs exist, and what resume does mid-mapStep. Does a finished item re-run? Is a failing item really fatal? This is the biggest unknown, and it decides whether we need the file journal.
3. config, log, clock.
4. `practice/` repo with known weak tests.
5. stryker + tests tools, Breaker, start-fix and diff guards. This is the core proof, tested on practice.
6. tirion tool + Writer + prompts. Prover.
7. night.ts + fileJob + state (lock, thread, reaper, workdir, file journal). This gives `--practice` end to end, then `--drill`, then `shift.ts`.
8. sonarqube tool + Scout. Then `--dry-run` on a real fork.
9. git, github, intent journal, Gatekeeper.
10. Budget, approvals, pause switch, watch mode.
11. Reporter + Discord + voice note.
12. Night Board. *(Done 22 Dec 2026: `npm run board` (`src/board.ts`, `src/board/`): the short version on top in morning-report.md's own words, the voice note, every pull request with its state, the six roles, the file at work, counters, the log tail, "OFFLINE since …", SonarQube's open issues, and the hours; a replay of any finished night from its folder; and `runs/<run>/night-board.html` saved at the end of each night, the voice note inside it.)*
13. Onboard + target CI template + Stryker→Sonar converter. Then more repos and the results table. *(Done 20 Dec 2026: `npm run onboard` (`src/onboard.ts`, detection in `src/tools/detect-target.ts`), `npm run results` (`runs/results.md`), and `npm run plug-test` (`scripts/plug-test.ts`) for judges.)*

## 6. Unclear or risky in the design

**Proof logic**
1. **Empty ranges pass the rule.** If an issue's range has zero mutants (a declaration, a type, a file-level issue with no `textRange`), "every mutant caught" is true with nothing tested. Should that be refused or allowed?
2. **What counts as "caught".** Stryker statuses beyond killed and survived need a decision: Timeout (Stryker counts it as killed), NoCoverage, CompileError/RuntimeError, Ignored.
3. **Resume inside a file.** The design checkpoints at workflow steps, but one file holds up to about 6 Writer runs. Unless Omega checkpoints within an item, a crash redoes paid Tirion work. Hence the proposed file journal.
4. **"Incremental mode" vs line ranges.** Stryker's incremental mode reuses previous results; restricting to lines is `--mutate file:lines`. They're different features. I'd use line ranges, with incremental as an optional speed-up.
5. **Mapping tests to mutants.** "Each test fails when its mutant is put back" needs per-test kill data (`coverageAnalysis: perTest`) or applying mutants by hand. That's slower, and harder on Jest.
6. **B can deadlock.** If the fix adds logic whose mutants survive, Task B may not touch tests, so it can't fix that. Should that go back to Task A, or end in gave_up?
7. **Stable mutant keys.** Approvals happen in the morning and apply the next night, so mutant keys must survive code changes (file + mutator + replacement + source text, not Stryker's ids).

**SonarQube**

8. **Gate for the head commit.** `api/qualitygates/project_status?pullRequest=` doesn't say which commit it judged. We'd need to cross-check the analysis (e.g. `api/project_pull_requests/list`, `api/ce/activity`) or risk reading a stale green.
9. **Gatekeeper hand-backs.** Do they share the Prover's 2 retries? Fixes after the PR is open mean commit 3+ or a force-push to the crew's own branch, which breaks "commit 1 tests, commit 2 fix".
10. **SECURITY filtering.** `issue_types` uses software qualities, and one issue can have several impacts. I'd drop any issue with *any* SECURITY impact, and hotspots are separate anyway.
11. **The Stryker→SonarQube converter.** I'm not aware of an official one; I need to check before relying on it. Running Stryker in the fork's CI also makes every PR's CI slower.
12. **Practice mode vs the Writer.** Practice mode "skips SonarQube", but the Writer must run `analyze_code_snippet`. Which wins in practice mode?

**Secrets and Tirion**

13. **Secrets vs the Writer's needs.** "Secrets never reach the AI" (`inheritEnv: false`), yet Tirion needs `ANTHROPIC_API_KEY`, and its MCP server needs `SONARQUBE_TOKEN`. We need to confirm the token reaches the MCP header without being visible to Tirion's shell tool. `GITHUB_TOKEN` must not be passed at all.
14. **Tirion's savings may not exist.** Priority 6 depends on a savings field in Tirion's final JSONL event. With Vortex off it may be missing or zero. That needs checking before the report depends on it.
15. **Timeouts.** `--timeout 900` equals the 15-minute runner minimum. The runner's timeout should be a bit larger (e.g. 960 s) so Tirion's own timeout exit is seen first. The `--resume` flag form also isn't spelled out in the design.
16. **Headless MCP setup.** `fail-on-ask` with User-settings MCP means a machine missing the allow rules fails every Writer run. Preflight should catch that.

**Time, control and scope**

17. **`min_hours` vs `stop_at`.** A start after 00:55 makes 6 hours run past 06:55. Which wins?
18. **What watch mode does with new work.** If it finds new upstream commits or issues while budget remains, does it start more files?
19. **The `graveyard:pause` label.** GitHub labels sit on issues and PRs, not repos. Which issue or PR carries it?
20. **Resetting the work folder on resume.** It throws away uncommitted Writer edits, so the journal must count only committed or proven work as done.
21. **Several repos.** It's unclear how several repos run: one night each, or several configs in sequence in one night? This decides the results table and the thread id.
22. **The 30-second check.** The "check it yourself in 30 seconds" command is probably slower than 30 s if it re-runs Stryker. Maybe just the new tests plus one mutant?
23. **Voice note.** No text-to-speech provider or key is named. macOS `say -o` works offline but is Mac-only, like `caffeinate`.
24. **Smaller points.**
    - `max_lines_changed_per_fix`: does it cover the test lines in task A?
    - The model names (`claude-*-5-5`) need checking against the account.
    - Serial gate waits of several minutes per PR eat into the night.

## 7. Step 10: budget, approvals, pause switch, watch mode and the survey (planned 18 Dec 2026)

The hackathon's qualifying rule: the agents run untouched for at least 6 hours in a row, and the log shows it. So a real night never ends, and never reports, before `max(stop_at, first start + min_hours)`, and it does real work for that whole time instead of padding it.

**The end time (decision 17).** The first start of a night saves `stopAt`, `minHours` and `endsAt` in `state/current-night.json`; every restart reads them back, so a crash never moves the end. `--stop-at HH:MM` (night and shift) replaces `stop_at` for one run, so a run can happen by day; the 6-hour minimum still holds. night.log's first line names the end time and the graveyard-shift commit; its last lines say how long the night ran, how much of it was active and the longest quiet gap.

**What the night does, in order.**
1. Fixes first: the Scout's files (SonarQube issues), one at a time, until `max_prs_per_night` or the budget runs out. Unchanged pipeline.
2. While the Gatekeeper waits for CI, and after the last fix, the Breaker runs the **mutation survey**: the target's riskiest files (cognitive complexity × uncovered share, from SonarQube's measures; files with no issue included), test-support code (mocks, test helpers) left out, each mutated by Stryker in line-range parts of a few minutes (sized from earlier timings), no model calls. Every finished part is kept in `state/survey-history.jsonl`, keyed by repo, file, line range and the file's own content (its git blob hash; the commit is kept too): a pause for a gate, the end of a run or a crash loses only the part in progress, the Gatekeeper reads the checks between parts, and a later run measures a part again only when its file changed, never because another commit landed (a CI pull request, a morning merge; `npm run survey-rekey` keys older entries the same way). Each file's mutation score and weakest spots (surviving mutants by function), with the runs that measured it, go to the run folder's `survey.md` and `survey.json`, the test-strength map over every run so far. A file no test reaches with the target's test command is said so and not tried again at that commit; any other Stryker failure keeps the last lines of its output.
3. **Watch mode** runs alongside, every 15 minutes: each of the night's pull requests (checks on the head commit, SonarQube's gate, review comments) and each target's base branch upstream. A failed gate goes back to Writer B within the file's 2 hand-backs and the budget (decision 18: never a new file).
4. **Report** only after the end time. If nothing is left (survey list done, no pull request needs anything), the log says so plainly once, and watch mode keeps checking every 15 minutes until the end.

Long steps log progress at least every 10 minutes (Stryker's tested/total mutants, "still working" lines for Writer runs and gate waits). Nothing waits for a person: possibly-harmless mutants go to the approval inbox for the morning.

**Kinds of run.** A real night is the above. `--only <file>` is a short test run: it ends when its files are done (no survey, no 6-hour wait) and its log says so; on a survey-only target it surveys that one file. Practice mode and `--dry-run` also end when done; a dry run writes the survey plan without running Stryker.

**New parts.**
- `src/state/budget.ts`: one `createSpendBudgetLedger` per night with a `priceTable` for each Claude model; Tirion's reported cost and every earlier agent charge carried in as `initialSpend`, each agent charge recorded in events.jsonl. When the budget is spent: no Writer run, no hand-back, no agent call; the survey and watch carry on.
- `src/state/approvals.ts` + `npm run approve`: a gated `accept_mutant({ mutantKey })` call per surviving mutant task A could not kill, queued in Omega's `FilePermissionStore` (`state/approvals.json`); the start-fix gate counts a granted key as approved; the command lists and approves (`--dry-run` shows only).
- `src/guards/pause.ts`: a `STOP` file in the repo root, or the label `graveyard:pause` on the pinned "Night switch" issue of this repo (decision 19), checked before every step; paused means no new step until it is lifted or the night ends.
- `src/roles/prover-agent.ts`: the Prover as an Omega agent (models.prover) whose tools are the deterministic checks; it writes the hand-back reasons, reviews task A's new tests (meaningful, readable, not duplicates), and judges any test lines the Writer removed or rewrote, shown the removed lines and the Writer's own reason (`tests_removal_review`). The code's checks still decide pass or fail; without the model the code's own reasons are used.
- `src/workflow/survey.ts`, `src/workflow/watch.ts`, `src/workflow/heartbeat.ts`, `src/report/night-time.ts`, `src/tracing.ts` (Future AGI traces when `FI_API_KEY` and `FI_SECRET_KEY` are set, project `graveyard-shift`).
- Targets: `survey_only: true` limits a target to the survey (no pull requests); `targets/actual.yml` used it until the fork had its CI (now 30 pull requests and $30 a night, with `ci:` settings for a focused, cached install on Actual's own Node). Stryker is installed in `<work folder>/.graveyard-stryker`, so yarn workspaces (Actual) are never touched by npm.
- The workflow graph becomes preflight → scout → files → survey_watch → report.
