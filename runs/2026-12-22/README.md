# Run 3, hour by hour

**22 December 2026, 00:12 to 06:59 IST: 6 h 46 min with nobody at the keyboard and no restarts.** The crew opened 14 pull requests. SonarQube's quality gate passed on all 14, and a person merged 12 of them later that day.

**Short on time?** The [Night Board](https://yashsoni998265.github.io/graveyard-shift/runs/2026-12-22/night-board.html) shows the whole night on one page. The full record is [night.log](night.log): 2,067 lines, as the crew wrote them. The table below points to the lines worth opening.

## The night in 13 moments

| Time | What happened | In the log |
| --- | --- | --- |
| 00:17 | **The plan.** The Scout picks 31 files from SonarQube's open issues, each with its reason | [L53](night.log#L53) |
| 00:17 | **The first fix.** The tests already catch all 3 planted bugs in Actual's `main.ts`, so Tirion may fix it. Tirion reads the issue and its rule from SonarQube, the Prover checks the fix, and the gate passes at 00:28 | [L173](night.log#L173), [L188](night.log#L188), [L199](night.log#L199), [L253](night.log#L253) |
| 00:49 | **A fix goes back.** The fix for cron-parser breaks a test that the crew had added earlier. The crew replaces that test, the Prover sends the next fix back once more, and the one after it passes | [L341](night.log#L341), [L374](night.log#L374), [L386](night.log#L386) |
| 01:06 | **No proof, no fix.** The tests still miss 6 of 8 planted bugs in `ynab4.ts`, so the crew gives up on the file | [L441](night.log#L441) |
| 01:06 | **The file in our video.** The tests miss 2 of 16 planted bugs in Hono's IP filter. Tirion writes the missing tests, all 16 are caught, and only then may the fix start | [L445](night.log#L445), [L450](night.log#L450), [L461](night.log#L461), [L498](night.log#L498) |
| 01:49 | **Three tries.** The Prover sends Tirion's fix for Hono's `utils.ts` back twice, each time with the reason. The third try passes, and so does the gate | [L618](night.log#L618), [L632](night.log#L632), [L692](night.log#L692) |
| 02:41 | **Refused.** Nothing can be proven about `client.ts`, so the crew leaves it alone | [L849](night.log#L849) |
| 03:58 | **A person decides.** No new test can catch the last 2 planted bugs in `schedules.ts`. They go to the approval inbox with the Prover's reason, because the crew never accepts them itself | [L1120](night.log#L1120) |
| 04:19 | **The network drops.** None of the 15 watched pull requests can be read. The crew logs it, and the next check at 04:35 works again | [L1274](night.log#L1274), [L1336](night.log#L1336) |
| 06:17 | **The mistake of the night.** The gate passes [actual #14](https://github.com/YashSoni998265/actual/pull/14), but its fix brings 2 new issues. The [morning report](morning-report.md) lists it first under "What went wrong" | [L1856](night.log#L1856) |
| 06:35 | **A lost connection.** The crew gives up on [actual #15](https://github.com/YashSoni998265/actual/pull/15) instead of waiting for its checks. That is in the report too | [L1912](night.log#L1912) |
| 06:45 | **A person decides, again.** One planted bug in `forecast-projection.ts` cannot be caught by any new test | [L1994](night.log#L1994) |
| 06:59 | **The end.** "ran 6 h 46 min unattended", with a longest quiet gap of 5 minutes. The report is written, checked and sent | [L2063](night.log#L2063), [L2065](night.log#L2065) |

## Every hour, all three tools

| Hour | 00 | 01 | 02 | 03 | 04 | 05 | 06 | Night |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Tirion runs | 6 | 9 | 3 | 7 | 8 | 5 | 5 | **43** |
| SonarQube gate reads on pull requests | 29 | 48 | 54 | 57 | 48 | 67 | 73 | **376** |
| Omega agent calls | 15 | 18 | 5 | 13 | 18 | 9 | 13 | **91** |
| Pull requests opened | 3 | 2 | 1 | 1 | 4 | 1 | 2 | **14** |

Count them yourself, from the root of the repo:

```sh
grep -c ": Tirion on " runs/2026-12-22/night.log     # 43
grep -c "SonarQube gate" runs/2026-12-22/night.log   # 376
grep -c "budget: charged" runs/2026-12-22/night.log  # 91
```

## What else is in this folder

| File | What it holds |
| --- | --- |
| [morning-report.md](morning-report.md) | The full report; [short version](morning-report-short.md), [voice note](morning-report.m4a) |
| [confirmed.json](confirmed.json) | SonarQube's own answer for each issue after the merge |
| [plan.md](plan.md) | The Scout's plan for the night |
| [survey.md](survey.md) | The test-strength map: how many planted bugs the tests catch, file by file |
| [files/](files) | Each file's planted bugs, Tirion's transcripts, diffs and pull request text |
| [sent-0659/](sent-0659) | The first version of the report, as it was sent at 06:59, before we corrected it |
