# Tonight's plan

- **github.com/YashSoni998265/cron-parser** (SonarQube `YashSoni998265_cron-parser`, targets/cron-parser.yml): 3 open issues, 1 file tonight, 1 issue left out

| # | File | Issues | Coverage | Cognitive complexity | Risk | Why |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | YashSoni998265/cron-parser: src/CronExpressionParser.ts | 2 (typescript:S7773 ×2) | 100% | 85 | 0 | Two global isNaN calls at line 519 can coerce non-numbers unexpectedly; switching to Number.isNaN removes that risk in a file with cognitive complexity 85 and full test coverage. |

## Waiting for review (1 pull request from earlier runs; watch mode checks them every 15 min)

- #7 YashSoni998265/cron-parser: src/fields/CronField.ts (graveyard/cron-parser-src-fields-cronfield)

## Left out (1 issues)

- AaKAKGGvi1fEi6AzsH93 in YashSoni998265/cron-parser: src/fields/CronField.ts: waiting for review in #7 (the crew's own pull request from an earlier run)
