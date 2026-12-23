# Graveyard Shift

A crew of AI agents that fixes SonarQube issues in real TypeScript repos overnight, but only where mutation testing has first proved that the repo's tests would catch a mistake.

> **It breaks your code before it's allowed to fix it.**

**Run 3, our main run:** [6 h 46 min unattended](runs/2026-12-22/night.log#L2063), [14 pull requests](runs/2026-12-22/morning-report.md), [12 of them merged since by a person](#run-3-in-numbers-22-dec-2026-cron-parser-actual-and-hono), [16 SonarQube issues fixed and confirmed by SonarQube after the merge](runs/2026-12-22/confirmed.json), planted bugs caught [64 of 76 before and 76 of 76 after](runs/2026-12-22/morning-report.md), [$6.25](runs/2026-12-22/morning-report.md).

**Demo video: link coming** · **[SonarQube Cloud](https://sonarcloud.io/summary/overall?id=YashSoni998265_graveyard-shift)** · **[Run 3's log](runs/2026-12-22/night.log)** · **[Run 3's Night Board](https://yashsoni998265.github.io/graveyard-shift/runs/2026-12-22/night-board.html)** · **[Judging? Every rule and where to check it](#judges-look-for)**

Every number below comes from the run records in [runs/](runs/), or from GitHub and SonarQube as they stood on 23 Dec 2026, and links to where it came from. Upstream contributors' email addresses in SonarQube's issue data are replaced with (author); nothing else in the logs was changed.

## The problem and the question

Many teams have a SonarQube backlog nobody gets to. An AI agent can clear it, but "the tests passed" proves little when the tests never looked at the lines that changed. A fix to untested code can break things quietly.

So our question was: **can a crew of agents fix a real backlog while you sleep, and prove each change is safe before it makes it?**

## How it works

Six roles hand one file from one to the next. Before the crew touches a line, Stryker plants small bugs (mutants) on the lines each SonarQube issue points at. The fix may start only when the tests catch every one, and code checks this, not a prompt ([`src/guards/start-fix.ts`](src/guards/start-fix.ts)).

```mermaid
flowchart LR
  S["Scout<br/>reads SonarQube,<br/>picks the file"] --> B["Breaker<br/>Stryker plants bugs<br/>on the issue lines"]
  B -- "some survive" --> WA["Writer A (Tirion)<br/>writes the missing tests"]
  WA --> PA["Prover<br/>5 runs in a row,<br/>each survivor now caught"]
  PA -- "fails (2 tries)" --> WA
  PA --> GATE{"start-fix gate:<br/>every planted<br/>bug caught?"}
  B -- "all caught" --> GATE
  GATE -- "yes" --> WB["Writer B (Tirion)<br/>fixes the issues"]
  WB --> PB["Prover<br/>full suite, bugs still caught,<br/>issues gone"]
  PB --> G["Gatekeeper<br/>one PR per file,<br/>CI + SonarQube gate"]
  G -- "a planted bug<br/>no test catches" --> WA
  G -- "a failed gate<br/>or a new issue" --> WB
  G --> R["Reporter<br/>the morning report"]
```

| Role | What it is | Its job |
| --- | --- | --- |
| Scout | Omega agent | Reads the open SonarQube issues, coverage and complexity, ranks the files, and says in one line why each one matters |
| Breaker | Tool (Stryker) | Plants bugs only on the issues' lines and counts the ones the tests catch and miss |
| Writer | Tirion, headless, with SonarQube's MCP tools | Task A writes tests that catch the surviving bugs. Task B fixes the file's issues after reading each rule with `show_rule` |
| Prover | Omega agent with check tools | Checks the work in code: only the allowed files changed, new tests pass [5 runs in a row](src/roles/prover.ts), each surviving bug is now killed by a new test, the full suite passes. Sends failures back to the Writer |
| Gatekeeper | A step in the Omega workflow (no model), with git, gh and SonarQube's Web API | Opens one pull request per file, waits for CI and SonarQube's quality gate on the head commit, and sends SonarQube's findings back to the Writer. **It never merges** |
| Reporter | Omega agent | Writes the morning report from the run's records, with every number checked against them |

A night is one Omega workflow (`mapStep` over the files). It saves progress with Omega's checkpointer and a SQLite store, and keeps a journal so no outside action (push, PR, label, post) happens twice. A supervisor restarts the night after a crash. The full design is in [docs/design.md](docs/design.md).

## What sets us apart

Tirion writes every change and SonarQube gates it, but first the crew proves, with planted bugs, that the tests would catch a mistake on the very lines it is about to change. Code enforces that proof, and SonarQube's gate also sees any planted bug a fix leaves uncaught.

### The five promises

1. **It only changes code your tests are proven to protect.** Before a fix, every bug planted on the issue's lines must be caught. If some are missed, the crew writes the tests first. If it still can't catch them, it leaves the code alone and asks you ([`start-fix.ts`](src/guards/start-fix.ts)).
2. **Every new test is proven.** It passes 5 runs in a row on your real code, and Stryker's `killedBy` names it as the test that catches the bug it was written for ([`prover.ts`](src/roles/prover.ts)).
3. **SonarQube can't be gamed.** The crew's SonarQube tools are read-only, and the two write tools are blocked. Each fork's CI feeds surviving planted bugs on a pull request's changed lines into SonarQube, so new untested logic fails the gate ([`src/tools/stryker-to-sonar.ts`](src/tools/stryker-to-sonar.ts)). The forks' main branches require a pull request and two passing checks, "Tests, mutants and SonarQube Cloud" and "SonarCloud Code Analysis", before a merge (`gh api repos/YashSoni998265/<fork>/branches/<main>/protection`).
4. **Nothing merges without you.** The crew's code has no merge step. A person reviews and merges in the morning, and decides on any planted bug the tests can't catch (`npm run approve`).
5. **It tells you what went wrong**, in plain words: lost files, failed checks, the network, its own mistakes ([docs/morning-report.md](docs/morning-report.md)).

## Results

### Across repos

From [runs/results.md](runs/results.md), written by `npm run results` from every run folder's own records. A run on several repos counts its whole time in each repo's row. The last column is GitHub now: the crew never merges, so every merge there was made by hand.

| Repo (our fork) | Runs | Time run | Files worked on | Pull requests | SonarQube issues fixed (confirmed by SonarQube after the merge) | Bugs planted | Spend | Merged now |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| [actual](https://github.com/YashSoni998265/actual) | 4 nights, 4 test runs, 3 dry runs | 31 h 32 min | 71 | 15 | 26 | 23,933 | $27.14 | [11 of 15](https://github.com/YashSoni998265/actual/pulls?q=is%3Apr+is%3Amerged) |
| [cron-parser](https://github.com/YashSoni998265/cron-parser) | 4 nights, 4 test runs, 3 dry runs | 29 h 2 min | 10 | 6 | 17 | 650 | $4.15 | [6 of 6](https://github.com/YashSoni998265/cron-parser/pulls?q=is%3Apr+is%3Amerged) |
| [hono](https://github.com/YashSoni998265/hono) | 3 nights, 5 test runs, 2 dry runs | 24 h 16 min | 33 | 16 | 25 | 610 | $9.91 | [15 of 16](https://github.com/YashSoni998265/hono/pulls?q=is%3Apr+is%3Amerged) |

**What SonarQube confirms.** The crew's 32 merged pull requests planned 69 different SonarQube issues, each counted once: SonarQube has closed 68 of them as fixed on main, and 1 is still open (hono #10). `npm run confirm` read this from SonarQube into each run's confirmed.json: [2026-12-18-one-file-test](runs/2026-12-18-one-file-test/confirmed.json), [Run 1](runs/2026-12-19/confirmed.json), [2026-12-19-1823](runs/2026-12-19-1823/confirmed.json), [2026-12-19-2129](runs/2026-12-19-2129/confirmed.json), [2026-12-20](runs/2026-12-20/confirmed.json), [2026-12-20-1852](runs/2026-12-20-1852/confirmed.json), [Run 2](runs/2026-12-20-2245/confirmed.json), [Run 3](runs/2026-12-22/confirmed.json), [2026-12-22-1933](runs/2026-12-22-1933/confirmed.json), [Run 4](runs/2026-12-22-2318/confirmed.json). Of all 37 pull requests, 32 are merged, 4 are open because each needs a person (actual [#3](https://github.com/YashSoni998265/actual/pull/3), [#14](https://github.com/YashSoni998265/actual/pull/14), [#15](https://github.com/YashSoni998265/actual/pull/15) and [#16](https://github.com/YashSoni998265/actual/pull/16)), and 1 is closed ([hono #12](https://github.com/YashSoni998265/hono/pull/12)).

The mutation survey, run between fixes, has mapped test strength in 58 of Actual's files (50.2 % of planted bugs caught: 11,968 of 23,849) and 4 of Hono's (80 %: 851 of 1,064) ([results.md](runs/results.md)).

### Run 3 in numbers (22 Dec 2026, cron-parser, Actual and Hono)

| | | Proof |
| --- | --- | --- |
| Unattended | **6 h 46 min**, 00:12 to 06:59 IST | [night.log, line 2063](runs/2026-12-22/night.log#L2063) |
| Restarts | **none** | [morning-report.md, cost and time](runs/2026-12-22/morning-report.md) |
| Pull requests | **14**, one per file | [morning-report.md, each pull request](runs/2026-12-22/morning-report.md) |
| SonarQube's quality gate | **passed on all 14** (but actual #14 has 2 open issues and actual #15 failed a CI check: see [Honest limits](#honest-limits)) | [morning-report.md](runs/2026-12-22/morning-report.md) |
| SonarQube issues fixed | **16**, confirmed by SonarQube after the merge of 12 pull requests; hono #10 fixed none, and hono #7 fixed 2 | [confirmed.json](runs/2026-12-22/confirmed.json) |
| Planted bugs the tests caught | **64 of 76** before, **76 of 76** after | [morning-report.md](runs/2026-12-22/morning-report.md) |
| At work in every hour | Tirion (43 runs), SonarQube (376 gate reads) and the Omega agents (91 calls), each in **7 of 7** hours | [the hour-by-hour table](runs/2026-12-22/morning-report.md) |
| Cost | **$6.25** in all; Tirion $5.29 of it, and Tirion's own savings $8.78 | [morning-report.md, cost and time](runs/2026-12-22/morning-report.md) |

12 of the 14 pull requests were merged by hand later that day: actual [#9](https://github.com/YashSoni998265/actual/pull/9)–[#13](https://github.com/YashSoni998265/actual/pull/13), hono [#5](https://github.com/YashSoni998265/hono/pull/5)–[#10](https://github.com/YashSoni998265/hono/pull/10) and cron-parser [#8](https://github.com/YashSoni998265/cron-parser/pull/8).

### Run 4 in numbers (22–23 Dec 2026, cron-parser, Actual and Hono)

| | | Proof |
| --- | --- | --- |
| Unattended | **7 h 37 min**, 23:18 to 06:55 IST | [morning-report.md, cost and time](runs/2026-12-22-2318/morning-report.md) |
| Restarts | **none** | [morning-report.md, cost and time](runs/2026-12-22-2318/morning-report.md) |
| Pull requests | **7**, one per file | [morning-report.md, each pull request](runs/2026-12-22-2318/morning-report.md) |
| SonarQube's quality gate | **passed on 6 of 7** (actual #16 failed it: see [What SonarQube caught](#what-sonarqube-caught)) | [morning-report.md](runs/2026-12-22-2318/morning-report.md) |
| Merged | **5** ([hono #13](https://github.com/YashSoni998265/hono/pull/13)–[#17](https://github.com/YashSoni998265/hono/pull/17)), with **5** SonarQube issues confirmed as fixed after the merge | [confirmed.json](runs/2026-12-22-2318/confirmed.json) |
| Closed | [hono #12](https://github.com/YashSoni998265/hono/pull/12), because it fixed nothing | [confirmed.json](runs/2026-12-22-2318/confirmed.json) |
| At work in every hour | Tirion (55 runs), SonarQube (460 gate reads) and the Omega agents (113 calls), each in **8 of 8** hours | [the hour-by-hour table](runs/2026-12-22-2318/morning-report.md) |
| Cost | "$19.13, all of it estimates: Tirion and the agents ran on our Team plan" | [morning-report.md](runs/2026-12-22-2318/morning-report.md) |

Run 4 ran 51 minutes longer than Run 3 but finished less: 5 merged pull requests and 5 confirmed fixes, against Run 3's 12 and 16. The reasons are in [Honest limits](#honest-limits).

## Judges look for

| The rules ask for | Where to check it |
| --- | --- |
| **To qualify:** built with Tirion, the repo connected to SonarQube, the gate passing on main | [Built with Tirion](#built-with-tirion) · [SonarQube Cloud](https://sonarcloud.io/summary/overall?id=YashSoni998265_graveyard-shift): gate Passed on main, 19,179 lines, 90.2 % coverage, 0 bugs, 0 vulnerabilities, 0 code smells (read 23 Dec 2026, 12:25 IST) |
| **To qualify:** agents on Omega working on their own for 6+ hours, with a log | [Run 4: 7 h 37 min](runs/2026-12-22-2318/morning-report.md) ([its log](runs/2026-12-22-2318/night.log)) · [Run 3: 6 h 46 min](runs/2026-12-22/night.log#L2063) · [Run 2: 8 h 19 min](runs/2026-12-20-2245/night.log#L1668) · [Run 1: 6 h 1 min](runs/2026-12-19/night.log#L448) |
| **To qualify:** the pull-the-plug test | [The plug pulled 3 times in a real run](runs/2026-12-20-1852/night.log#L11-L35), ending in ["finished steps redone: 0"](runs/2026-12-20-1852/night.log#L93) · [run it yourself](#the-pull-the-plug-test-for-judges) |
| **How well you used Tirion and SonarQube** (25): Tirion central to the build, SonarQube issues found and fixed where you can see it, the gate passing on real code | Tirion wrote every change, by day and by night ([Built with Tirion](#built-with-tirion)) · [What SonarQube caught](#what-sonarqube-caught) · 68 SonarQube issues fixed and confirmed by SonarQube after the merge, in the crew's 32 merged pull requests: 26 + 17 + 25 ([results.md](runs/results.md), [what SonarQube confirms](#across-repos)), and 32 of its 37 pull requests are merged now ([actual](https://github.com/YashSoni998265/actual/pulls?q=is%3Apr+is%3Amerged), [cron-parser](https://github.com/YashSoni998265/cron-parser/pulls?q=is%3Apr+is%3Amerged), [hono](https://github.com/YashSoni998265/hono/pulls?q=is%3Apr+is%3Amerged)) |
| **How well you used Omega** (25): clear roles that hand off, no finished work repeated after a restart, a long readable log | [Six roles](#how-it-works) · Omega's checkpointer + SQLite store ([docs/design.md](docs/design.md)) · ["finished steps redone: 0"](runs/2026-12-20-2245/night.log#L1670) after Run 2's restart · [Run 3's log](runs/2026-12-22/night.log) |
| **How well the two tools work together** (20): Good, Better, Best | **Best:** the Omega workflow hands every code change to Tirion, and on the forks nothing merges until SonarQube's checks pass (branch protection). The Scout picks the work from SonarQube's issues, and the Gatekeeper sends SonarQube's findings back to Tirion |
| **Would a real team leave this running?** (20): a real chore, work you can trust | [The five promises](#the-five-promises) · [Would your team leave it running?](#would-your-team-leave-it-running) · three real open-source projects, 37 pull requests |
| **Demo video** (10) | Link coming |
| **Best Morning Report** (bonus) | [The morning report](#the-morning-report): Discord, email, voice note and the Night Board |

## The morning report

Run 3's short version, corrected after P16 and again on 23 Dec ([morning-report-short.md](runs/2026-12-22/morning-report-short.md); the full report is [morning-report.md](runs/2026-12-22/morning-report.md)):

> **☀️ Good morning**
>
> Here is what happened while you were asleep.
> <sub>Tue 22 Dec 2026 · 00:12–06:59 IST · cron-parser, actual and hono</sub>
>
> **✅ Done**
> - **16 SonarQube issues fixed**, confirmed by SonarQube after the merge
> - SonarQube's quality gate passed on all 14 pull requests
> - Tests: 64 of 76 planted bugs caught before, **76 of 76** after
>
> **⚠️ What went wrong**
> - [actual #14](https://github.com/YashSoni998265/actual/pull/14): a fix for 1 issue, but SonarQube found 2 new ones in it (S2310, “Remove this assignment of "i"”, lines 55 and 56)
> - hono #10 was merged, but SonarQube still shows its issue open on main
> - [actual #15](https://github.com/YashSoni998265/actual/pull/15): the check “Tests, mutants and SonarQube Cloud” failed: “Stryker did not finish on the changed lines (time limit 10 minutes, or an error); see its step”
> <sub>8 more causes in the full report.</sub>
>
> **🙋 Needs you · about 30 min**
> - Fix or close actual #14 · re-run or close actual #15
> - Decide on 6 planted bugs in 3 files: `npm run approve`
>
> **🕐 Every hour**
> 🟩🟩🟩🟩🟩🟩🟩 Tirion · 43 runs
> 🟩🟩🟩🟩🟩🟩🟩 SonarQube · 376 gate reads
> 🟩🟩🟩🟩🟩🟩🟩 Omega agents · 91 calls
> <sub>One square per hour, 00:00–06:59; ⬜ = idle.</sub>
>
> **🎞️ The night in 4 panels**
> 🌙 **00:12** I clocked in on cron-parser, actual and hono with 31 files on the list and a long night of planting bugs ahead.
> ⛈️ **04:19** The network dropped, and watch mode could not read any of its 15 pull requests; I stared at the wall until it came back.
> 🛠️ **hono #7** utils.ts had 2 SonarQube issues fixed, confirmed by SonarQube after the merge, after the Prover sent it back 2 times; its tests now catch 5 of 5 planted bugs, up from 3.
> ☕ **06:59** 5 things need you, about 30 min; time ran out with 1 file part-way and 9 not started. The rest is yours, with my compliments.
>
> <sub>🎧 Voice note attached · 📄 Full report: runs/2026-12-22/morning-report.md · no restarts · cost $6.25</sub>
> <sub>Written again at 11:30 from the night's records; first sent at 06:59.</sub>

**Why it was corrected.** The [first version, sent at 06:59](runs/2026-12-22/sent-0659/morning-report-short.md) ([all of it](runs/2026-12-22/sent-0659/)), got most numbers right, but some lines said things the run did not do. It counted actual #14 as ready ("17 SonarQube issues in 13 pull requests") although its fix brought 2 new SonarQube issues. It said actual #15's gate was "not read", and so passed on 13 of 14, although watch mode had read actual #15's passed gate at 06:51, and it never said that actual #15's CI check failed. And it said "10 files part-way" when 9 of them never started. The rules that now prevent these are in [docs/morning-report.md, "Every line true"](docs/morning-report.md#every-line-true). The second correction came on 23 Dec, when we asked SonarQube about every issue (`npm run confirm`, [confirmed.json](runs/2026-12-22/confirmed.json)): the total stayed 16, but hono #7 had fixed 2 issues, not 1, and hono #10 had fixed none.

**Run 4's report** is [morning-report.md](runs/2026-12-22-2318/morning-report.md), and the version it sent at 06:55 is in [sent-0655/](runs/2026-12-22-2318/sent-0655/).

**The voice note.** [morning-report.m4a](runs/2026-12-22/morning-report.m4a) is the same short version read aloud ([its script](runs/2026-12-22/morning-report-voice.txt)), in Samantha's voice from macOS `say`.

**The Night Board.** A one-page dashboard of the night: the short version on top, the voice note as a player, every pull request, the six roles, the hours and SonarQube's open issues. It opens with nothing running.

![Run 3's Night Board](docs/night-board-run3.png)

**[Open Run 3's Night Board](https://yashsoni998265.github.io/graveyard-shift/runs/2026-12-22/night-board.html)** (GitHub Pages; [the file](runs/2026-12-22/night-board.html)). `npm run board -- runs/<run>` serves it live, or replays a finished night minute by minute.

## Would your team leave it running?

- **It only touches what it can prove.** In Run 3 it refused 1 file with nothing to prove, gave up on 1, and left 6 planted bugs in 3 files for a person to decide ([morning-report.md](runs/2026-12-22/morning-report.md)).
- **It never merges.** Small pull requests, one file each, each with its proof and a one-line check you can run yourself.
- **It survives the night.** A supervisor restarts it after a crash. Run 2 restarted once, and the restart redid nothing ([night.log](runs/2026-12-20-2245/night.log#L1670)). Run 2 also kept running through a 35-minute network drop, though it lost 5 files to it (see [Honest limits](#honest-limits)).
- **It stays inside its lines:** allowed paths, a cap on lines changed, a budget, a stop time, never security issues (those go to a person), and a pause switch (a `STOP` file, or the `graveyard:pause` label on the pinned "Night switch" issue).
- **No secrets reach the AI.** Tirion runs with no keys in its environment, and gitleaks runs in CI.

## What SonarQube caught

**In the crew's own work, at night:**

- **Actual #14:** the fix cleared 1 issue but added 2 new ones (S2310, “Remove this assignment of "i"”, lines 55 and 56). SonarQube still shows both as open ([SonarQube](https://sonarcloud.io/summary/new_code?id=YashSoni998265_actual&pullRequest=14)). The crew now sends such a fix back to the Writer, and never labels it ready ([docs/morning-report.md](docs/morning-report.md#the-crew-lives-up-to-it)).
- **Actual #16 (Run 4):** it passed all the Prover's checks, then failed SonarQube's gate, because CI found 2 planted bugs on its changed lines that no test catches (lines 473 and 511). It is not merged ([pull request](https://github.com/YashSoni998265/actual/pull/16), [SonarQube](https://sonarcloud.io/summary/new_code?id=YashSoni998265_actual&pullRequest=16), [morning-report.md](runs/2026-12-22-2318/morning-report.md)).
- **Actual #3 (Run 2):** the fix left a planted bug on its changed lines that no test catches (line 506: `[latitude, longitude]` → `[]`). Our converter fed it into SonarQube, and the gate failed. It still fails today, so the pull request was never merged ([pull request](https://github.com/YashSoni998265/actual/pull/3), [morning-report.md](runs/2026-12-20-2245/morning-report.md)).

**In this repo, while Tirion built it** (each fixed on its pull request before the merge):

| Rule | What it would have allowed | Fixed in |
| --- | --- | --- |
| tssecurity:S8707, path traversal | A `--config` path, or another folder argument, outside the repository | [83d0612](https://github.com/YashSoni998265/graveyard-shift/commit/83d0612), [6aa395d](https://github.com/YashSoni998265/graveyard-shift/commit/6aa395d), [e27d744](https://github.com/YashSoni998265/graveyard-shift/commit/e27d744), [551cb73](https://github.com/YashSoni998265/graveyard-shift/commit/551cb73); the one finding that reached main, fixed in [#6](https://github.com/YashSoni998265/graveyard-shift/pull/6) |
| S8786, regex backtracking | Slow regexes on long log lines and reports | [897c730](https://github.com/YashSoni998265/graveyard-shift/commit/897c730), [23cb60b](https://github.com/YashSoni998265/graveyard-shift/commit/23cb60b), [267dce7](https://github.com/YashSoni998265/graveyard-shift/commit/267dce7), [ad77880](https://github.com/YashSoni998265/graveyard-shift/commit/ad77880), [74d236a](https://github.com/YashSoni998265/graveyard-shift/commit/74d236a), [f6d63fe](https://github.com/YashSoni998265/graveyard-shift/commit/f6d63fe) |
| S4790, weak hash | SHA-1 in the crew's own code | [51ebebd](https://github.com/YashSoni998265/graveyard-shift/commit/51ebebd) |
| S4036, command by name | Running `git` through a PATH lookup | [ad77880](https://github.com/YashSoni998265/graveyard-shift/commit/ad77880) |
| S2871, sort | Sorting text without `localeCompare` | [c027802](https://github.com/YashSoni998265/graveyard-shift/commit/c027802), [43da9f1](https://github.com/YashSoni998265/graveyard-shift/commit/43da9f1) |
| S5850, regex anchors | An anchor mixed into an alternation | [c027802](https://github.com/YashSoni998265/graveyard-shift/commit/c027802), [6aa395d](https://github.com/YashSoni998265/graveyard-shift/commit/6aa395d) |
| S3516, one return value | A method that always returned the same value | [c1b9642](https://github.com/YashSoni998265/graveyard-shift/commit/c1b9642) |

## Take a tool away

- **Without Omega**, a crash at 3 AM loses the night. Omega's checkpoints and journal let the crew pick up again without redoing finished work, and its three agents (Scout, Prover, Reporter) run on it, with the Gatekeeper as one of its steps.
- **Without Tirion**, nobody writes the tests or the fixes. Tirion wrote this repo's code in the sessions below, and writes every test and fix at night.
- **Without SonarQube**, nothing picks the work and nothing stops a bad merge. SonarQube supplies the backlog, the rules Tirion reads, and the gate each pull request must pass.

## Honest limits

- **Run 1 sat idle for most of its hours.** The Scout and Prover models had no price in the budget's price table, so the Omega agents made 0 calls all night ([night.log](runs/2026-12-19/night.log#L17)). After the first hour, Tirion made no more runs either. Tirion, SonarQube and the Omega agents all worked in 0 of 7 hours ([morning-report.md](runs/2026-12-19/morning-report.md)). Fixed in [#13](https://github.com/YashSoni998265/graveyard-shift/pull/13). Run 1's report says 15 SonarQube issues fixed, but SonarQube confirmed 13: the two on line 519 of cron-parser's CronExpressionParser.ts were still open after Run 1's cron-parser #5 and were fixed by Run 3's cron-parser #8 ([confirmed.json](runs/2026-12-19/confirmed.json)).
- **Run 2 lost files to the network, and its report crashed.** From 05:31 to 06:06 the network was down for 35 minutes. Tirion could not start 17 times, and 5 files were lost ([morning-report.md](runs/2026-12-20-2245/morning-report.md)). At 07:05 the morning report step crashed (`The "path" argument must be of type string`, [night.log](runs/2026-12-20-2245/night.log#L1669)), so the report in its folder was written afterwards from the night's records. Fixed in [#20](https://github.com/YashSoni998265/graveyard-shift/pull/20) and [#22](https://github.com/YashSoni998265/graveyard-shift/pull/22).
- **Run 3's actual #14 is not ready.** SonarQube flagged that its fix added 2 issues (S2310, lines 55 and 56). That night the crew still labelled it `graveyard:ready`; the label was removed on 22 Dec. Since [#27](https://github.com/YashSoni998265/graveyard-shift/pull/27), the crew sends such fixes back to the Writer and removes the label.
- **Run 3's actual #15 is not ready.** Its gate passed, but the check "Tests, mutants and SonarQube Cloud" failed because Stryker's first test run timed out after 5 minutes ("Initial test run timed out!" in [its CI log](https://github.com/YashSoni998265/actual/actions/runs/50940335586/job/157254587690)), so it never finished on the changed lines. At 06:35 a network error made the crew stop waiting for it.
- **A fix that wasn't one.** Run 3's hono #10 and Run 4's hono #12 both changed the slow regex in src/router/reg-exp-router/trie.ts and counted it as fixed, but SonarQube still flags it (S8786, [SonarQube](https://sonarcloud.io/project/issues?id=YashSoni998265_hono&open=AaKTD5G7J7EgO8WEZdLv), [Run 3's confirmed.json](runs/2026-12-22/confirmed.json), [Run 4's](runs/2026-12-22-2318/confirmed.json)). A pull request's analysis shows only new issues, so the crew could not see it that night. Now the report says "fixed" only after SonarQube has closed the issue on main ([#32](https://github.com/YashSoni998265/graveyard-shift/pull/32)).
- **Our own survey broke Actual's test run in Run 4.** Mutation runs we stopped left copies of the project behind, the project's test command ran those copies too, and 6 files were given up. At 06:38 the Prover told Tirion, Tirion moved the copies out of the way, and at 06:43 the full suite passed ([night.log, lines 1808](runs/2026-12-22-2318/night.log#L1808) and [1842](runs/2026-12-22-2318/night.log#L1842), [morning-report.md](runs/2026-12-22-2318/morning-report.md)). Fixed in [#34](https://github.com/YashSoni998265/graveyard-shift/pull/34): every Stryker run's copy is deleted once its processes are gone, however it ended, and leftovers are cleared before every full suite and when a night starts or picks up again.
- **SonarQube's picture of Actual was older than its code.** Five merges within 77 seconds (actual #9 to #13, 12:04:25 to 12:05:42 UTC on 22 Dec) were analysed in the wrong order: actual #10's came last, so main's newest analysis lacked actual #11 to #13 ([SonarQube's activity](https://sonarcloud.io/project/activity?id=YashSoni998265_actual)). So Run 4's Scout planned 3 files that were already fixed. Tirion found nothing to change in them, and they were given up ([morning-report.md](runs/2026-12-22-2318/morning-report.md)). Fixed in [#34](https://github.com/YashSoni998265/graveyard-shift/pull/34): when a night starts, the Scout compares the commit of main's newest analysis with main's head, and leaves out the issues in files that changed between them, saying so in the log and the report.
- **22 of Run 4's 55 Tirion runs stopped early**; 20 of them had left a command running in the background. The Prover still checked what each one left ([morning-report.md](runs/2026-12-22-2318/morning-report.md)). Fixed in [#34](https://github.com/YashSoni998265/graveyard-shift/pull/34): the Writer's instructions now say to call `task_output`, `task_stop` and `read_tool_output` only through `invoke_deferred_tool`, to run only the tests of its own file, in the foreground, and never the whole suite or Stryker.
- **Watch mode mixed up pull requests with the same number in two repos:** it kept them by number alone, so hono #8, #9 and #10 pushed cron-parser #8, actual #9 and actual #10 out of Run 3's watch, and hono #16 pushed out actual #16 in Run 4 (fixed in [#34](https://github.com/YashSoni998265/graveyard-shift/pull/34)).
- **No night has run since the fixes in #34**, so only their tests prove them so far.
- **The logs of Run 3 and Run 4 say "a crash cut it off"** 41 and 12 times (`grep -c "a crash cut it off" runs/2026-12-22/night.log runs/2026-12-22-2318/night.log`). Nothing crashed: those survey files have no tests that reach them. We left the logs as they were written.
- **The clock ran out** in Run 3 with 1 file part-way and 9 not started, and in Run 4 with 6 files not started.
- **Some planted bugs can't be caught** by any test (logging-only changes, equivalent conditions). The crew asks a person instead of guessing: 6 in Run 3, and 17 in Run 4.
- **New tests describe today's behaviour**, so a person still reviews them.
- **TypeScript and JavaScript only**, and three repos so far, all our own forks.
- **The model provider changed.** From P16 on, Tirion ran on its built-in Claude Code provider, because our Anthropic API budget ran out (the workspace hit its spending limit on 22 Dec). Since P17 ([#30](https://github.com/YashSoni998265/graveyard-shift/pull/30)), the crew's own agents run on Claude Code too (`models.provider: claude_code` in [graveyard.yml](graveyard.yml)).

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

Tirion wrote this repo in one session per build step. After P1's plan, each session ended in a pull request: Tirion read the pull request's SonarQube gate and issues with its SonarQube tools, and fixed what they found. Costs are each session's own record (`tirion sessions list --json`, its `cost.estimated_usd_micros`).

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
| P12 | The Night Board (on Claude Code) | [#28](https://github.com/YashSoni998265/graveyard-shift/pull/28) | $16.65 |
| P13 | Onboarding, the results table and the plug test | [#16](https://github.com/YashSoni998265/graveyard-shift/pull/16) | $7.02 |
| P13b | Hono joins the crew | [#17](https://github.com/YashSoni998265/graveyard-shift/pull/17) | $11.71 |
| P13c | Each project's own formatter | [#18](https://github.com/YashSoni998265/graveyard-shift/pull/18) | $8.19 |
| P14 | This README and the run logs (on Claude Code) | [#29](https://github.com/YashSoni998265/graveyard-shift/pull/29) | $10.14 |
| P15 | The crew keeps going on its own (two sessions) | [#22](https://github.com/YashSoni998265/graveyard-shift/pull/22) | $16.50 |
| P16 | Every line true (stopped when the API budget ran out, then finished on Claude Code) | [#27](https://github.com/YashSoni998265/graveyard-shift/pull/27) | $19.46 + $11.69 |
| P17 | The Omega agents on Claude Code (`models.provider: claude_code`), for Run 4 | [#30](https://github.com/YashSoni998265/graveyard-shift/pull/30) | $13.04 |
| P17b | Run 4's report lines: each hand-back's own reason, cost lines that say what is an estimate | [#31](https://github.com/YashSoni998265/graveyard-shift/pull/31) | $5.55 |
| P18a | "Fixed" only as SonarQube confirmed it after the merge (`npm run confirm`) (two sessions) | [#32](https://github.com/YashSoni998265/graveyard-shift/pull/32) | $0.35 + $45.57 |

**Tirion's cost savings**, from its own records for this workspace (`tirion savings --scope workspace`, read on 23 Dec): across 31 sessions, Tirion's own estimate at list prices is $326.79, and without its savings it would have been about $440.88, a reduction of at most 25.87 %. That estimate is not what we paid: P12, P14, P16's second session, P17, P17b and P18a ran on Tirion's Claude Code provider (our Team plan) and were not billed per token. At night, Tirion's own savings in Run 3 were $8.78 ([morning-report.md](runs/2026-12-22/morning-report.md)).

**SonarQube at night.** Tirion reads the rule behind each issue before it fixes it: 18 `show_rule` calls in Run 3, in every one of its 7 hours ([the hour-by-hour table](runs/2026-12-22/morning-report.md)). This repo's own gate is Passed on main ([SonarQube Cloud](https://sonarcloud.io/summary/overall?id=YashSoni998265_graveyard-shift)).

## AI tools used besides Tirion

- **Claude Code**, for planning, reviews, docs and the video edit. From P16 on, it was also Tirion's model provider (Tirion's built-in `claude_code` provider, on our Team plan).
- **The Claude models the agents call**, by role ([graveyard.yml](graveyard.yml)):
  - Scout: Claude Haiku 5.5
  - Writer (Tirion): Claude Sonnet 5.5
  - Prover: Claude Sonnet 5.5
  - Reporter: Claude Opus 5.5
- **The voice note's voice** is macOS `say` with Samantha, not an AI text-to-speech model.

## License

[MIT](LICENSE)
