# Graveyard Shift

[![SonarQube quality gate](https://sonarcloud.io/api/project_badges/measure?project=YashSoni998265_graveyard-shift&metric=alert_status)](https://sonarcloud.io/summary/overall?id=YashSoni998265_graveyard-shift) [![Coverage](https://sonarcloud.io/api/project_badges/measure?project=YashSoni998265_graveyard-shift&metric=coverage)](https://sonarcloud.io/summary/overall?id=YashSoni998265_graveyard-shift) [![Bugs](https://sonarcloud.io/api/project_badges/measure?project=YashSoni998265_graveyard-shift&metric=bugs)](https://sonarcloud.io/summary/overall?id=YashSoni998265_graveyard-shift) [![Vulnerabilities](https://sonarcloud.io/api/project_badges/measure?project=YashSoni998265_graveyard-shift&metric=vulnerabilities)](https://sonarcloud.io/summary/overall?id=YashSoni998265_graveyard-shift) [![Code smells](https://sonarcloud.io/api/project_badges/measure?project=YashSoni998265_graveyard-shift&metric=code_smells)](https://sonarcloud.io/summary/overall?id=YashSoni998265_graveyard-shift)

**A crew of AI agents that works through your SonarQube backlog while you sleep, and changes code only where your tests are proven to catch a mistake.**

> **It breaks your code before it's allowed to fix it.**

**Tirion** writes every change · **Omega** runs the night · **SonarQube** picks the work and checks every pull request

<a href="https://youtu.be/p39QjMFVAJI"><img src="docs/demo-video.jpg" width="720" alt="Watch the demo video: Graveyard Shift"></a>

**[Watch the demo video](https://youtu.be/p39QjMFVAJI)** (2 min 59 s)

| 68 | 32 of 37 | 76 of 76 | $6.25 |
| :---: | :---: | :---: | :---: |
| SonarQube issues closed, [confirmed by SonarQube](#across-repos) after the merge | pull requests merged, every one by a person | planted bugs caught in [Run 3](#four-nights) once the crew had added tests (64 before) | for all of Run 3: 6 h 46 min on its own, 16 confirmed fixes |

**[Run 3 on one page](https://yashsoni998265.github.io/graveyard-shift/runs/2026-12-22/night-board.html)** · **[Run 3's log](runs/2026-12-22/night.log)** · **[SonarQube Cloud](https://sonarcloud.io/summary/overall?id=YashSoni998265_graveyard-shift)** · **[Pull the plug yourself, in 2 minutes](#the-pull-the-plug-test-for-judges)**

The crew works on our own forks of three open-source projects: [Actual](https://github.com/YashSoni998265/actual), [Hono](https://github.com/YashSoni998265/hono) and [cron-parser](https://github.com/YashSoni998265/cron-parser). The numbers on this page come from the run records in [runs/](runs/), or from GitHub and SonarQube as they stood on 23 Dec 2026.

## For the judges

| You score | In short | Where to look |
| --- | --- | --- |
| **Tirion and SonarQube** (25) | Tirion wrote all the code in this repo, and writes every test and every fix at night. SonarQube picks the work, explains each rule and gates every pull request. This repo's own gate passes on 19,402 lines, with 90.2 % coverage and 0 open issues | [By day and by night](#tirion-and-sonarqube-by-day-and-by-night) · [What SonarQube caught](#what-sonarqube-caught) · [Every Tirion session](#built-with-tirion) |
| **Omega** (25) | Six roles hand one file along inside one Omega workflow. A restart redoes 0 finished steps. Four nights on its own, from 6 h 1 min to 8 h 19 min, each with a readable log | [Omega runs the night](#omega-runs-the-night) · [Four nights](#four-nights) |
| **How they work together** (20) | The Omega workflow hands every code change to Tirion, and hands it back with the reason when a check fails: 81 times in three nights. Nothing merges until SonarQube's checks pass | [One real file, start to finish](#working-together-one-real-file-start-to-finish) |
| **Would a real team leave this running?** (20) | It never merges. Every merged fix changes one source file and adds 12 lines at most; half of them add just one | [Would your team leave it running?](#would-your-team-leave-it-running) |
| **Demo video** (10) | Tirion building the project, the agents at work, the pull-the-plug test and the morning report | [Watch it](https://youtu.be/p39QjMFVAJI) |
| **Best Morning Report** | Discord, email, a voice note and a one-page board. What went wrong comes second, right after what got done | [The morning report](#the-morning-report) |

**To qualify:** [built with Tirion](#built-with-tirion) · [SonarQube gate passed on main](https://sonarcloud.io/summary/overall?id=YashSoni998265_graveyard-shift) · [more than 6 hours on its own, four times](#four-nights) · [the plug pulled 3 times in a real run, 0 finished steps redone](runs/2026-12-20-1852/night.log#L93)

## The problem

Many teams have a SonarQube backlog nobody gets to. An AI agent can clear it, but "the tests passed" proves little when the tests never looked at the lines that changed. A fix to untested code can break things quietly.

So we asked: **can a crew of agents work through a real backlog while you sleep, and prove that your tests would catch a mistake before it changes a line?**

## How it works

Six roles hand one file from one to the next. First, Stryker plants small bugs (mutants) on the lines each SonarQube issue points at. The fix may start only when the tests catch them all, and code checks this, not a prompt ([`start-fix.ts`](src/guards/start-fix.ts)).

<img src="docs/how-it-works.png" width="100%" alt="How one file gets fixed, inside one Omega workflow. 1 Scout, an Omega agent, reads the open SonarQube issues and ranks the files. 2 Breaker plants small bugs with Stryker. 3 Writer, Tirion, writes the missing tests first, then the fix. 4 Prover, an Omega agent, checks it by running it. 5 Gatekeeper opens one pull request per file and waits for CI and SonarQube's gate. 6 Reporter, an Omega agent, writes the morning report. Work that is not proven, or fails the gate, goes back to the Writer with the reason. A person merges.">

| Role | What it is | Its job |
| --- | --- | --- |
| Scout | Omega agent | Reads the open SonarQube issues, coverage and complexity, ranks the files, and says in one line why each one matters |
| Breaker | Tool (Stryker) | Plants bugs only on the issues' lines and counts the ones the tests catch and miss |
| Writer | Tirion, headless, with SonarQube's MCP tools | Task A writes tests that catch the surviving bugs. Task B fixes the file's issues after reading each rule with `show_rule` |
| Prover | Omega agent with check tools | Checks the work in code: only the allowed files changed, new tests pass [5 runs in a row](src/roles/prover.ts), each surviving bug is now killed by a new test, the full suite passes. Sends failures back to the Writer |
| Gatekeeper | A step in the Omega workflow (no model), with git, gh and SonarQube's Web API | Opens one pull request per file, waits for CI and SonarQube's quality gate on the head commit, and sends SonarQube's findings back to the Writer. **It never merges** |
| Reporter | Omega agent | Writes the morning report from the run's records, with every number checked against them |

The full design is in [docs/design.md](docs/design.md).

## Working together: one real file, start to finish

`src/jsx/utils.ts` in Hono, from Run 3: 8 minutes, 4 Tirion runs, $0.27. Every step links to its line in the log.

| Time | Who | What happened |
| --- | --- | --- |
| [00:17](runs/2026-12-22/night.log#L60) | **Scout** (Omega) | Picks the file from SonarQube's open issues: S5850 on line 21 and S2310 on line 148 |
| [01:46](runs/2026-12-22/night.log#L566) | **Breaker** (Stryker) | Plants 5 bugs on those lines. The tests miss 2, so no fix is allowed yet |
| [01:46](runs/2026-12-22/night.log#L568) | **Tirion** | Writes tests for the 2 missed bugs |
| [01:47](runs/2026-12-22/night.log#L587) | **Prover** (Omega) | The new tests pass 5 times in a row and catch both bugs, so [the fix may start](runs/2026-12-22/night.log#L595) |
| [01:48](runs/2026-12-22/night.log#L605) | **Tirion** with **SonarQube** | Reads both rules with `show_rule`, then fixes the code |
| [01:49](runs/2026-12-22/night.log#L614) | **Prover** (Omega) | Sends it back: a bug planted on a changed line goes unnoticed. [Tirion gets the reason](runs/2026-12-22/night.log#L618) and tries again |
| [01:50](runs/2026-12-22/night.log#L628) | **Prover** (Omega) | Sends the second try back too: one planted bug still goes unnoticed |
| [01:51](runs/2026-12-22/night.log#L642) | **Prover** (Omega) | Third try: all 7 bugs planted on the changed lines are caught |
| [01:51](runs/2026-12-22/night.log#L650) | **Gatekeeper** (Omega) | Opens [hono #7](https://github.com/YashSoni998265/hono/pull/7) and waits for CI and SonarQube |
| [01:54](runs/2026-12-22/night.log#L692) | **SonarQube** | Quality gate passed. The pull request is labelled ready |
| 17:36 | **A person** | [Merges it](https://github.com/YashSoni998265/hono/pull/7) |
| 17:37 | **SonarQube** | [Closes both issues as fixed](runs/2026-12-22/confirmed.json) |

**The loop is strict.** In Runs 2, 3 and 4, the crew handed work back to Tirion 81 times, each time with the reason: 79 times after the Prover's checks, and twice after SonarQube's gate ([first](runs/2026-12-20-2245/night.log#L160), [second](runs/2026-12-20-2245/night.log#L207)). `grep -c "hand-back, resuming"` counts them in the three logs: 37, 11 and 33.

**Take one tool away and it falls apart.**

- **Without Omega**, a crash at 3 AM loses the night, and there is no Scout, Prover or Reporter.
- **Without Tirion**, nobody writes the tests or the fixes.
- **Without SonarQube**, nothing picks the work, and nothing stops a bad merge.

## Omega runs the night

One night is one Omega workflow: check the setup, let the Scout plan, work through the files one by one, survey and watch, report. The Scout, the Prover and the Reporter are Omega agents, each with its own instructions and model. Tirion runs as an Omega subagent.

| Omega feature | What it does for the crew | Code | At work in a real log |
| --- | --- | --- | --- |
| `defineWorkflow`, `toolStep`, `mapStep` | The night itself, one file after another | [night.ts](src/night.ts) | [31 files planned](runs/2026-12-22/night.log#L53) |
| `createWorkflowCheckpointer` on a `SqliteWorkflowRunStore` | Saves every step, so a restart picks up the same run | [night.ts](src/night.ts) | ["picked up again"](runs/2026-12-20-1852/night.log#L13) |
| Durable journals: `SqliteOmegaDurableTaskJournalStore`, `runOmegaDurableTaskEpoch` | A finished step replays its saved answer, and no push, pull request or label happens twice | [journal.ts](src/state/journal.ts) | ["already done …, not repeated"](runs/2026-12-22/night.log#L693) |
| `runAgent` with `tool`s | The Scout, the Prover and the Reporter | [roles/](src/roles) | [91 agent calls in Run 3](runs/2026-12-22/morning-report.md) |
| `SubagentSupervisor`, `CommandSubagentRunner`, `LocalSandbox` | Runs Tirion with a time limit, and with no API keys in its environment | [tirion.ts](src/tools/tirion.ts) | ["Tirion on src/jsx/utils.ts"](runs/2026-12-22/night.log#L568) |
| Approval inbox: `PermissionController`, `FilePermissionStore` | A planted bug no test can catch waits for a person, who decides with `npm run approve` | [approvals.ts](src/state/approvals.ts) | ["waiting for you"](runs/2026-12-22/night.log#L24) |
| Spend budget: `createSpendBudgetLedger`, `createSpendBudgetedModelProvider` | One spending cap for the whole night | [budget.ts](src/state/budget.ts) | ["budget: charged"](runs/2026-12-22/night.log#L574) |
| `ModelProvider` | A provider of our own, so the same agents run on an API key or on a Claude Code login | [claude-code.ts](src/tools/claude-code.ts) | [Run 4's agents](runs/2026-12-22-2318/night.log#L55) |
| `createFutureAgiTraceSinkFromEnv` | Ready to send traces to Future AGI when its keys are set. We had none, so our traces stayed local | [tracing.ts](src/tracing.ts) | ["traces stay local"](runs/2026-12-22/night.log#L3) |

**Finished work is never done twice.** We pulled the plug three times in [one real run](runs/2026-12-20-1852/night.log). Each time the crew picked up where it had stopped:

```text
18:53  night       picked up again: … steps done: preflight; next: scout; …
18:53  night       picked up again: … steps done: preflight, scout; files done: 0; next: files; …
19:12  night       picked up again: src/middleware/body-limit/index.ts after break-1; …
19:34  night       finished steps redone: 0
```

A supervisor also restarts the night after a crash. What we learned about Omega 1.5.0 on the way, each point checked by a test, is in [docs/omega-notes.md](docs/omega-notes.md).

## Tirion and SonarQube, by day and by night

- **By day, Tirion built the crew.** All the code here was written in Tirion, one session per build step ([every session and its cost](#built-with-tirion)). Tirion read each pull request's quality gate and issues with its SonarQube tools and fixed what they found. Every pull request we merged had passed SonarQube's gate.
- **By night, Tirion is the Writer.** It runs headless, writes the missing tests, then the fix. Before a fix it reads the rule with SonarQube's `show_rule`: 18 times in Run 3, in every one of its 7 hours.
- **SonarQube has the first and the last word.** The Scout plans from its issues. Its gate checks every pull request, and our CI feeds it any planted bug a fix leaves uncaught ([`stryker-to-sonar.ts`](src/tools/stryker-to-sonar.ts)). The report says "fixed" only once SonarQube has closed the issue on main (`npm run confirm`).
- **Nobody merges past it, not even us.** On all three forks, GitHub accepts a merge into main only when "Tests, mutants and SonarQube Cloud" and "SonarCloud Code Analysis" have both passed, and that rule binds everyone. GitHub shows it publicly: [Actual](https://api.github.com/repos/YashSoni998265/actual/branches/master), [Hono](https://api.github.com/repos/YashSoni998265/hono/branches/main), [cron-parser](https://api.github.com/repos/YashSoni998265/cron-parser/branches/master).

### What SonarQube caught

**In the crew's work, at night.** Three pull requests are still open because of it:

- **[actual #3](https://github.com/YashSoni998265/actual/pull/3) (Run 2):** the fix left a planted bug that no test catches. The gate failed, and [SonarQube's findings went back to Tirion](runs/2026-12-20-2245/night.log#L160) twice. It still fails.
- **[actual #14](https://github.com/YashSoni998265/actual/pull/14) (Run 3):** the fix cleared 1 issue but added 2 new ones (S2310). Since [#27](https://github.com/YashSoni998265/graveyard-shift/pull/27), the crew sends such a fix back to Tirion and never labels it ready.
- **[actual #16](https://github.com/YashSoni998265/actual/pull/16) (Run 4):** it passed all the Prover's checks, then failed SonarQube's gate on 2 planted bugs that CI found on its changed lines.

**In this repo, while Tirion built it.** Each was fixed on its pull request before the merge, except one path traversal that reached main and was fixed in [#6](https://github.com/YashSoni998265/graveyard-shift/pull/6):

| Rule | What it would have allowed | Fixed in |
| --- | --- | --- |
| tssecurity:S8707, path traversal | A `--config` path, or another folder argument, outside the repository | [83d0612](https://github.com/YashSoni998265/graveyard-shift/commit/83d0612), [6aa395d](https://github.com/YashSoni998265/graveyard-shift/commit/6aa395d), [e27d744](https://github.com/YashSoni998265/graveyard-shift/commit/e27d744), [551cb73](https://github.com/YashSoni998265/graveyard-shift/commit/551cb73), [#6](https://github.com/YashSoni998265/graveyard-shift/pull/6) |
| S8786, regex backtracking | Slow regexes on long log lines and reports | [897c730](https://github.com/YashSoni998265/graveyard-shift/commit/897c730), [23cb60b](https://github.com/YashSoni998265/graveyard-shift/commit/23cb60b), [267dce7](https://github.com/YashSoni998265/graveyard-shift/commit/267dce7), [ad77880](https://github.com/YashSoni998265/graveyard-shift/commit/ad77880), [74d236a](https://github.com/YashSoni998265/graveyard-shift/commit/74d236a), [f6d63fe](https://github.com/YashSoni998265/graveyard-shift/commit/f6d63fe) |
| S4790, weak hash | SHA-1 in the crew's own code | [51ebebd](https://github.com/YashSoni998265/graveyard-shift/commit/51ebebd) |
| S4036, command by name | Running `git` through a PATH lookup | [ad77880](https://github.com/YashSoni998265/graveyard-shift/commit/ad77880) |
| S2871, sort | Sorting text without `localeCompare` | [c027802](https://github.com/YashSoni998265/graveyard-shift/commit/c027802), [43da9f1](https://github.com/YashSoni998265/graveyard-shift/commit/43da9f1) |
| S5850, regex anchors | An anchor mixed into an alternation | [c027802](https://github.com/YashSoni998265/graveyard-shift/commit/c027802), [6aa395d](https://github.com/YashSoni998265/graveyard-shift/commit/6aa395d) |
| S3516, one return value | A method that always returned the same value | [c1b9642](https://github.com/YashSoni998265/graveyard-shift/commit/c1b9642) |

## Would your team leave it running?

1. **It only changes code your tests are proven to protect.** Before a fix, every bug planted on the issue's lines must be caught. If some are missed, the crew writes the tests first. If it still can't catch them, it leaves the code alone and asks you ([`start-fix.ts`](src/guards/start-fix.ts)).
2. **Every new test is proven too.** It passes 5 runs in a row on your real code, and Stryker names it as the test that catches the bug it was written for ([`prover.ts`](src/roles/prover.ts)).
3. **The changes are small.** One pull request per file. Half of the 32 merged fixes add a single line of source, and the largest adds 12. Each pull request lists its issues, its proof and a "Check it yourself in 30 seconds" step ([an example](https://github.com/YashSoni998265/hono/pull/7)).
4. **Nothing merges without you.** The crew has no merge step. Its SonarQube tools are read-only, so it can't mark an issue as accepted either.
5. **It stays inside its lines.** Allowed folders, a cap on changed lines, a budget and a stop time are set per repo ([graveyard.yml](graveyard.yml)). Security issues always go to a person. A `STOP` file, or the `graveyard:pause` label on GitHub, pauses it.
6. **It is cheap.** Run 3 cost $6.25 for 16 confirmed fixes, about $0.39 each.
7. **It tells you what went wrong,** in plain words: lost files, failed checks, the network, its own mistakes.
8. **Adding a repo takes one command and a short checklist.** `npm run onboard -- OWNER/NAME` forks it, finds its test runner, writes its settings, opens the pull request that adds its CI, and prints the few steps only a person can do ([Setup](#setup)).

## The morning report

It arrives as a Discord message, an email, a [45-second voice note](runs/2026-12-22/morning-report.m4a) and a one-page Night Board. All of them say what got done, what went wrong and what needs you. The written ones also show every hour of the night, and the night in 4 panels.

**[Open Run 3's Night Board](https://yashsoni998265.github.io/graveyard-shift/runs/2026-12-22/night-board.html)**, or `npm run board -- runs/<run>` to replay a finished night minute by minute.

![Run 3's Night Board: done, what went wrong, needs you, every hour, and the night in 4 panels](docs/night-board-run3.png)

| In Discord | In Gmail |
| :---: | :---: |
| ![Run 3's morning report in Discord, with the voice note](docs/morning-report-discord.png) | ![Run 3's morning report in Gmail](docs/morning-report-email.png) |

<sub>Run 3's report as it arrived when we posted the corrected version again, on 23 Dec at 12:11. The first version arrived at 06:59 on 22 Dec.</sub>

**Every number is checked against the run's records before it is sent**, and what went wrong always has its place near the top. We learned to be this strict the hard way: the [first version of Run 3's report](runs/2026-12-22/sent-0659/) counted [actual #14](https://github.com/YashSoni998265/actual/pull/14) as ready although its fix had added 2 issues, and missed the failed check on [actual #15](https://github.com/YashSoni998265/actual/pull/15). We corrected it from the night's own records, kept the first version, and turned each mistake into [a rule the report now follows](docs/morning-report.md#every-line-true).

Read them all: Run 3 [short](runs/2026-12-22/morning-report-short.md) and [full](runs/2026-12-22/morning-report.md) · [Run 4](runs/2026-12-22-2318/morning-report.md) · [Run 2](runs/2026-12-20-2245/morning-report.md) · [Run 1](runs/2026-12-19/morning-report.md)

## Results

### Four nights

| | Run 1 · 19 Dec | Run 2 · 20 Dec | **Run 3 · 22 Dec, our main run** | Run 4 · 22 Dec |
| --- | --- | --- | --- | --- |
| Unattended for | [6 h 1 min](runs/2026-12-19/night.log#L448) | [8 h 19 min](runs/2026-12-20-2245/night.log#L1668) | [**6 h 46 min**](runs/2026-12-22/night.log#L2063) | [7 h 37 min](runs/2026-12-22-2318/morning-report.md) |
| Hours with Tirion, SonarQube and the Omega agents all at work | 0 of 7 | 7 of 10 | **7 of 7** | 8 of 8 |
| Pull requests | 3, all merged | 7, 6 merged | **14, 12 merged** | 7, 5 merged |
| SonarQube issues closed after the merge | [13](runs/2026-12-19/confirmed.json) | [10](runs/2026-12-20-2245/confirmed.json) | [**16**](runs/2026-12-22/confirmed.json) | [5](runs/2026-12-22-2318/confirmed.json) |
| Planted bugs the tests caught, before and after | 125, then 145 of 145 | 51, then 59 of 59 | **64, then 76 of 76** | 36 of 36, both times |
| Cost | $1.42 | $10.45 | **$6.25** | $19.13, an estimate |

In Run 3, SonarQube's quality gate passed on all 14 pull requests. In that one night the crew read the gate 376 times, ran Tirion 43 times and made 91 agent calls ([Run 3, hour by hour](runs/2026-12-22/README.md), with the log lines worth opening).

### Across repos

All four nights and our test runs. The full table is in [runs/results.md](runs/results.md), written by `npm run results` from every run's own records.

| Repo (our fork) | SonarQube issues closed | Pull requests merged | Files worked on | Bugs planted | Spend |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Actual](https://github.com/YashSoni998265/actual) | 26 | [11 of 15](https://github.com/YashSoni998265/actual/pulls?q=is%3Apr+is%3Amerged) | 71 | 23,933 | $27.14 |
| [Hono](https://github.com/YashSoni998265/hono) | 25 | [15 of 16](https://github.com/YashSoni998265/hono/pulls?q=is%3Apr+is%3Amerged) | 33 | 610 | $9.91 |
| [cron-parser](https://github.com/YashSoni998265/cron-parser) | 17 | [6 of 6](https://github.com/YashSoni998265/cron-parser/pulls?q=is%3Apr+is%3Amerged) | 10 | 650 | $4.15 |
| **All** | **68** | **32 of 37** | **114** | **25,193** | **$41.20** |

<sub>Run 4's share of the spend, $19.13, is an estimate.</sub>

**"Closed" is SonarQube's word, not ours.** After each merge, `npm run confirm` asks SonarQube about every issue and saves the answers in the run's `confirmed.json`. The 32 merged pull requests were for 69 different issues: SonarQube has closed 68, and 1 is still open ([hono #10](https://github.com/YashSoni998265/hono/pull/10)). SonarQube rates all 68 as reliability issues, 8 of them high and 60 medium, and they cover 12 of its rules. 44 of the 68 come from the four nights and 24 from our test runs. Of the other 5 pull requests, 4 wait for a person (actual [#3](https://github.com/YashSoni998265/actual/pull/3), [#14](https://github.com/YashSoni998265/actual/pull/14), [#15](https://github.com/YashSoni998265/actual/pull/15), [#16](https://github.com/YashSoni998265/actual/pull/16)) and 1 is closed ([hono #12](https://github.com/YashSoni998265/hono/pull/12)).

**A free extra:** between fixes, the crew surveys how strong your tests are. It has mapped 58 of Actual's files, where the tests catch 50.2 % of planted bugs, and 4 of Hono's, where they catch 80 % ([results.md](runs/results.md)).

## Honest limits

- **Run 1 sat idle for most of its hours.** A missing price kept the Omega agents from making a single call, and Tirion made no more runs after the first hour. Fixed in [#13](https://github.com/YashSoni998265/graveyard-shift/pull/13). In Runs 3 and 4, all three tools worked in every hour.
- **Run 2 lost 5 files to a 35-minute network drop,** and its report had to be written afterwards from the night's records. Fixed in [#20](https://github.com/YashSoni998265/graveyard-shift/pull/20) and [#22](https://github.com/YashSoni998265/graveyard-shift/pull/22).
- **Run 4 finished less than Run 3 in more time.** Leftovers of our own survey broke Actual's test run, and 22 of 55 Tirion runs stopped early. [#34](https://github.com/YashSoni998265/graveyard-shift/pull/34) tackles both, but no night has run since to show it.
- **One merged fix wasn't one.** SonarQube still flags the regex in [hono #10](https://github.com/YashSoni998265/hono/pull/10). That is why the report now waits for SonarQube's word.
- **Some planted bugs can't be caught by any test,** so a person decides on them: 6 in Run 3, 17 in Run 4. New tests describe today's behaviour, so a person reviews those too.
- **TypeScript and JavaScript only,** and three repos so far, all our own forks.

The full list, with log lines for each: [docs/limits.md](docs/limits.md).

## Setup

You need macOS (for `caffeinate` and the voice note; elsewhere the voice note is skipped), Node.js 22.18 or later, git, the [GitHub CLI](https://cli.github.com/) signed in, [Tirion](https://github.com/tirioncode/tirion), and a SonarQube Cloud account.

1. **Get the code and its packages.**
   ```sh
   git clone https://github.com/YashSoni998265/graveyard-shift.git
   cd graveyard-shift
   npm ci
   npm ci --prefix practice
   ```
2. **Add your secrets.** Copy `.env.example` to `.env` and fill in `ANTHROPIC_API_KEY` (the crew's Omega agents, when `models.provider` is `anthropic`; with `claude_code` they run on this machine's Claude Code login through `claude -p`, and their costs are Claude Code's own estimates), `GITHUB_TOKEN` (fine-grained, for the target repo only) and `SONARQUBE_TOKEN` (a SonarQube user token). `DISCORD_WEBHOOK_URL`, `RESEND_API_KEY` with `REPORT_EMAIL_TO`, and `FI_API_KEY` with `FI_SECRET_KEY` (Future AGI traces) are optional. `.env` is never committed.
3. **Give Tirion its model and SonarQube's tools.** Sign Tirion in (`tirion auth`). Then add Sonar's hosted SonarQube MCP server to your User settings as an HTTP server named `sonarqube`:
   ```sh
   tirion mcp add --user sonarqube --transport http --url https://api.sonarcloud.io/mcp \
     --http-header SONARQUBE_ORG=<your organization> --required --permission-default allow \
     --blocked-tool change_sonar_issue_status --blocked-tool change_security_hotspot_status
   tirion mcp secret set sonarqube --header Authorization   # paste: Bearer <your SonarQube user token>
   tirion mcp test sonarqube
   ```
   The two write tools stay blocked, so the crew can read SonarQube but never mark an issue as accepted. Night runs use `--prompt-permission-mode fail-on-ask`, so the read tools must be allowed up front.
4. **Onboard a repo.** `npm run onboard -- OWNER/NAME` forks it, finds its package manager, test runner and package folder, writes `targets/<name>.yml`, and opens a pull request in the fork that adds its CI. It then prints the steps only a person can do: enable Actions, import the fork into SonarQube Cloud, switch off Automatic Analysis, and add `SONAR_TOKEN`. Every setting is explained in [graveyard.yml](graveyard.yml).
5. **Try a dry run.** `npm run night -- --dry-run --config targets/<name>.yml` plans the night and opens nothing.
6. **Start the shift before bed.** `npm run shift -- --config targets/<name>.yml` (repeat `--config` for several repos). It keeps the Mac awake, restarts the night after a crash, and works until the later of `stop_at` and start + 6 hours.
7. **In the morning,** read the report (Discord, email, or `runs/<run>/morning-report.md`), merge what is ready, and decide on planted bugs with `npm run approve`. After you merge, `npm run confirm -- runs/<run>` asks SonarQube which issues are really closed. `npm run board -- runs/<run>` opens the Night Board.

### The pull-the-plug test for judges

It needs no API keys and no Tirion or SonarQube account: a practice night on [practice/](practice/), with the same fakes as the CI tests, in under 2 minutes.

1. `npm ci && npm ci --prefix practice` (once).
2. `npm run plug-test`
3. When it prints **">>> Pull the plug now"**, press **Ctrl+C** within the 30-second countdown.
4. Run `npm run plug-test` again.
5. The last lines say `picked up again: the same run (…)`, `finished steps redone: 0` and `fake Tirion, Stryker and Prover calls made twice: 0`.

You can pull the plug at any moment, with Ctrl+C or `kill -9`; finished steps are never redone, and only the step that was running starts again.

The same test with real Tirion, Stryker and GitHub is in [runs/2026-12-20-1852](runs/2026-12-20-1852/night.log): the plug was pulled 3 times, and the run ended with `finished steps redone: 0`.

## Built with Tirion

Tirion wrote all the code in this repo, in one session per build step. After P1's plan, each session ended in a pull request: Tirion read the pull request's SonarQube gate and issues with its SonarQube tools, and fixed what they found. Costs are each session's own record (`tirion sessions list --json`, its `cost.estimated_usd_micros`).

| Session | What it built | Pull request | Cost |
| --- | --- | --- | ---: |
| P1 | The plan ([docs/plan.md](docs/plan.md)) | — | $0.43 |
| P2 | Skeleton, config, CI with SonarQube Cloud and gitleaks | [#1](https://github.com/YashSoni998265/graveyard-shift/pull/1) | $1.46 |
| P3 | The Omega spike, the night log and the clock | [#2](https://github.com/YashSoni998265/graveyard-shift/pull/2) | $7.03 |
| P4 | The practice repo, the Breaker and the guards | [#3](https://github.com/YashSoni998265/graveyard-shift/pull/3) | $4.46 |
| P5 | The Writer (Tirion as a worker) and the Prover | [#4](https://github.com/YashSoni998265/graveyard-shift/pull/4) | $5.01 |
| P6 | The night as an Omega workflow, resume, drill and shift | [#5](https://github.com/YashSoni998265/graveyard-shift/pull/5) | $7.50 |
| P6b | SonarQube's path-traversal finding (S8707) | [#6](https://github.com/YashSoni998265/graveyard-shift/pull/6) | $1.24 |
| P7 | The SonarQube client and the Scout | [#7](https://github.com/YashSoni998265/graveyard-shift/pull/7) | $7.95 |
| P8 | The forks' CI and the Stryker-to-SonarQube converter | [#8](https://github.com/YashSoni998265/graveyard-shift/pull/8) | $5.85 |
| P9 | The Gatekeeper and the intent journal | [#9](https://github.com/YashSoni998265/graveyard-shift/pull/9) | $9.66 |
| P10 | Six-hour nights: survey, watch mode, budget, approvals, pause | [#11](https://github.com/YashSoni998265/graveyard-shift/pull/11) | $20.14 |
| P10b | Fixes from Run 1 | [#13](https://github.com/YashSoni998265/graveyard-shift/pull/13) | $17.84 |
| P10c | Actual's fork CI, fixes all night | [#14](https://github.com/YashSoni998265/graveyard-shift/pull/14) | $16.44 |
| P11 | The morning report | [#15](https://github.com/YashSoni998265/graveyard-shift/pull/15) | $12.97 |
| P11b | The morning report for a 60-second read | [#19](https://github.com/YashSoni998265/graveyard-shift/pull/19) | $10.80 |
| P11c | Run 2's report: no crash, true numbers (headless) | [#20](https://github.com/YashSoni998265/graveyard-shift/pull/20), [#21](https://github.com/YashSoni998265/graveyard-shift/pull/21) | $12.94 |
| P11d–f | The 4 panels, email, one clear voice, the Reporter's words arrive | [#23](https://github.com/YashSoni998265/graveyard-shift/pull/23), [#24](https://github.com/YashSoni998265/graveyard-shift/pull/24), [#25](https://github.com/YashSoni998265/graveyard-shift/pull/25) | $19.04 |
| P12 | The Night Board | [#28](https://github.com/YashSoni998265/graveyard-shift/pull/28) | $16.65 |
| P13 | Onboarding, the results table and the plug test | [#16](https://github.com/YashSoni998265/graveyard-shift/pull/16) | $7.02 |
| P13b | Hono joins the crew | [#17](https://github.com/YashSoni998265/graveyard-shift/pull/17) | $11.71 |
| P13c | Each project's own formatter | [#18](https://github.com/YashSoni998265/graveyard-shift/pull/18) | $8.19 |
| P14 | This README and the run logs | [#29](https://github.com/YashSoni998265/graveyard-shift/pull/29) | $10.14 |
| P15 | The crew keeps going on its own (two sessions) | [#22](https://github.com/YashSoni998265/graveyard-shift/pull/22) | $16.50 |
| P16 | Every line of the report true (two sessions) | [#27](https://github.com/YashSoni998265/graveyard-shift/pull/27) | $19.46 + $11.69 |
| P17 | A second way for the Omega agents to reach their models (`models.provider: claude_code`), for Run 4 | [#30](https://github.com/YashSoni998265/graveyard-shift/pull/30) | $13.04 |
| P17b | Run 4's report lines: each hand-back's own reason, cost lines that say what is an estimate | [#31](https://github.com/YashSoni998265/graveyard-shift/pull/31) | $5.55 |
| P18a | "Fixed" only as SonarQube confirmed it after the merge (`npm run confirm`) (two sessions) | [#32](https://github.com/YashSoni998265/graveyard-shift/pull/32) | $0.35 + $45.57 |
| P18 README | Run 4 and what SonarQube confirms, in this README and the run records | [#33](https://github.com/YashSoni998265/graveyard-shift/pull/33) | $4.74 |
| P18b | Run 4's causes: Stryker's leftovers, SonarQube's late analysis, the Writer's commands, watch mode | [#34](https://github.com/YashSoni998265/graveyard-shift/pull/34) | $11.92 |
| P19 | This README, rewritten for judges and teams | [#35](https://github.com/YashSoni998265/graveyard-shift/pull/35) | in P20's session |

The last session, P20 (the demo video, the guide to Run 3, the picture of the flow and one flaky test), is not in the table: P19 ran in the same session, and its cost was still growing when it wrote this.

Up to P16's first session, Tirion reached its model through our Anthropic API key. Since then it has used its own `claude_code` provider, on our Team plan, which is not billed per token.

**What Tirion saved.** By its own records for this workspace (`tirion savings --scope workspace`, read on 23 Dec): across 33 sessions its estimate at list prices is $343.45, and without its savings it would have been about $465.01, a reduction of at most 26.14 %. In Run 3, Tirion's own savings were $8.78 ([morning-report.md](runs/2026-12-22/morning-report.md)).

## Tools we used

**Tirion is the main tool.** It wrote all the code in this repo by day, and it writes every test and every fix at night.

The event asks for a list of any other AI tools, so here it is:

- **Claude Code**, for planning, reviews, documents (such as the design and the report's specification) and the video edit.
- **Claude's models** behind the roles ([graveyard.yml](graveyard.yml)): Haiku 5.5 for the Scout, Sonnet 5.5 for the Prover and for Tirion at night, Opus 5.5 for the Reporter and for Tirion by day.

The voice note is read by macOS `say`, which is not an AI model.

## License

[MIT](LICENSE)
