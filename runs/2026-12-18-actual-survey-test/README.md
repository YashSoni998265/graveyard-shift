# 18 Dec 2026, 16:56–17:26: one Actual file surveyed (a --only test run, not a night)

`npm run night -- --config targets/actual.yml --only src/server/transactions/transaction-rules.ts`, on our fork YashSoni998265/actual (packages/loot-core, survey only: no pull requests). It measures how long the mutation survey takes on a real file, so the nights can be sized honestly.

| Step | Time |
| --- | --- |
| Preflight: fresh clone of the fork (full history) | 4 min |
| `corepack yarn install` and Stryker into `.graveyard-stryker/` | under 1 min (yarn's cache was warm from an earlier probe; a cold install took 1 min 5 s) |
| Scout: SonarQube issues and measures (2 671 files measured, 283 ranked for the survey) | seconds |
| Survey of `transaction-rules.ts` (1 423 lines, cognitive complexity 289, ranked #3): 1 215 mutants | **25 min** |
| The whole run | 29 min 28 s (`time`: 1 767 s real, 7 443 s user: about 4 cores busy) |

Result: 730 caught, 484 not caught, 1 invalid (RuntimeError): mutation score **60.1%**. Weakest spot: `conditionsToAQL.mapConditionToActualQL`, 110 surviving mutants. See `survey.md`.

Sizing: about 50 mutants a minute on this machine, with loot-core's suite (1 831 tests, 2 min on its own). A night of 6 hours after the fixes surveys roughly 14 files of this size, more as the ranked list reaches smaller files. The raw Stryker reports (16 MB) stay out of git (`runs/*/survey/`).
