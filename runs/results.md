# Results

One row per target repo, built by `npm run results` from every run folder in runs/ (its events.jsonl and survey.json); practice runs are left out.
A run on several repos counts its time in each of their rows; its planted bugs go to the repo whose files they were planted in, and the spend no file owns (the Scout, the Reporter) is shared evenly.

| Repo | Runs | Time run | Files worked on | Pull requests | Green | SonarQube issues fixed | Files not fixed | Bugs planted (mutants) | Survey: files, mutation score | Spend |
| --- | --- | --- | ---: | --- | --- | ---: | ---: | ---: | --- | ---: |
| [YashSoni998265/actual](https://github.com/YashSoni998265/actual) | 1 night, 4 test runs, 1 dry run | 8 h 45 min | 3 | 1 ([#2](https://github.com/YashSoni998265/actual/pull/2)) | 1 ([#2](https://github.com/YashSoni998265/actual/pull/2)) | 12 | 2 | 21619 | 32 files, 50.8 % (10137 of 19939 caught; 2026-12-19) | $1.49 |
| [YashSoni998265/cron-parser](https://github.com/YashSoni998265/cron-parser) | 1 night, 4 test runs, 1 dry run | 6 h 15 min | 8 | 5 ([#3](https://github.com/YashSoni998265/cron-parser/pull/3), [#4](https://github.com/YashSoni998265/cron-parser/pull/4), [#5](https://github.com/YashSoni998265/cron-parser/pull/5), [#6](https://github.com/YashSoni998265/cron-parser/pull/6), [#7](https://github.com/YashSoni998265/cron-parser/pull/7)) | 5 ([#3](https://github.com/YashSoni998265/cron-parser/pull/3), [#4](https://github.com/YashSoni998265/cron-parser/pull/4), [#5](https://github.com/YashSoni998265/cron-parser/pull/5), [#6](https://github.com/YashSoni998265/cron-parser/pull/6), [#7](https://github.com/YashSoni998265/cron-parser/pull/7)) | 17 | 3 | 596 | — | $1.85 |

## The runs

| Run folder | Kind | Started (UTC) | Repos | Time run | Files | Green PRs | Bugs planted | Spend |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| [2026-12-18-actual-dry-run](2026-12-18-actual-dry-run/) | dry run | 2026-12-18 11:22 | YashSoni998265/actual | 3 min | 0 | 0 | 0 | $0.00 |
| [2026-12-18-actual-survey-test](2026-12-18-actual-survey-test/) | test run | 2026-12-18 11:26 | YashSoni998265/actual | 29 min | 0 | 0 | 1215 | $0.00 |
| [2026-12-18-dry-run](2026-12-18-dry-run/) | dry run | 2026-12-18 04:13 | YashSoni998265/cron-parser | 0 min | 0 | 0 | 0 | $0.00 |
| [2026-12-18-one-file-test](2026-12-18-one-file-test/) | test run | 2026-12-18 09:55 | YashSoni998265/cron-parser | 4 min | 1 | 1 | 14 | $0.08 |
| [2026-12-19](2026-12-19/) | night | 2026-12-19 01:33 | YashSoni998265/cron-parser, YashSoni998265/actual | 6 h 1 min | 4 | 3 | 20474 | $1.42 |
| [2026-12-19-1823](2026-12-19-1823/) | test run | 2026-12-19 12:53 | YashSoni998265/cron-parser | 5 min | 1 | 1 | 5 | $0.10 |
| [2026-12-19-1829](2026-12-19-1829/) | test run | 2026-12-19 12:59 | YashSoni998265/cron-parser | 1 min | 1 | 0 | 15 | $0.11 |
| [2026-12-19-1831](2026-12-19-1831/) | test run | 2026-12-19 13:01 | YashSoni998265/cron-parser | 1 min | 1 | 0 | 30 | $0.14 |
| [2026-12-19-1949](2026-12-19-1949/) | test run | 2026-12-19 14:19 | YashSoni998265/actual | 37 min | 1 | 0 | 182 | $0.48 |
| [2026-12-19-2036](2026-12-19-2036/) | test run | 2026-12-19 15:06 | YashSoni998265/actual | 52 min | 1 | 0 | 182 | $0.65 |
| [2026-12-19-2129](2026-12-19-2129/) | test run | 2026-12-19 15:59 | YashSoni998265/actual | 40 min | 1 | 1 | 98 | $0.36 |
