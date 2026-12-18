# Tonight's plan (dry run: no pull requests)

- **github.com/YashSoni998265/cron-parser** (SonarQube `YashSoni998265_cron-parser`, targets/cron-parser.yml): 28 open issues, 5 files tonight, 11 issues left out; SonarQube has no coverage for this project, so files rank by complexity alone

| # | File | Issues | Coverage | Cognitive complexity | Risk | Why |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | YashSoni998265/cron-parser: src/CronExpression.ts | 1 (typescript:S7773 ×1) | — | 96 | 96 | Replaces a global parseInt call at line 219 in a very complex file (complexity 96); a low-risk edit, but the parsing logic is hard to follow. |
| 2 | YashSoni998265/cron-parser: src/CronExpressionParser.ts | 13 (typescript:S7773 ×13) | — | 85 | 85 | Thirteen mostly mechanical fixes replace global parseInt, isNaN and NaN with Number equivalents between lines 293 and 612 in a complexity-85 parser. |
| 3 | YashSoni998265/cron-parser: src/CronFieldCollection.ts | 1 (typescript:S7773 ×1) | — | 70 | 70 | Swapping the parseInt call at line 168 for Number.parseInt is a one-line change in a complexity-70 collection, so review is quick. |
| 4 | YashSoni998265/cron-parser: src/fields/CronField.ts | 1 (typescript:S7737 ×1) | — | 24 | 24 | Line 95 uses an object literal as the default for options; the fix is small in this field class (complexity 24). |
| 5 | YashSoni998265/cron-parser: src/CronFileParser.ts | 1 (typescript:S8786 ×1) | — | 8 | 8 | The regex at line 60 backtracks super-linearly and may slow parsing on long inputs; the file is simple (complexity 8), so the fix is contained. |

## Left out (11 issues)

- AaKAKGGqi1fEi6AzsH90 in YashSoni998265/cron-parser: .github/workflows/release.yml: has a SECURITY impact: a person handles it
- AaKAKGFTi1fEi6AzsH9z in YashSoni998265/cron-parser: .github/workflows/pr-quality.yml: has a SECURITY impact: a person handles it
- AaKAKGHni1fEi6AzsH-O in YashSoni998265/cron-parser: scripts/render-pr-quality-comment.mjs: has a SECURITY impact: a person handles it
- AaKAKGHmi1fEi6AzsH-N in YashSoni998265/cron-parser: scripts/generate-coverage-badges.mjs: has a SECURITY impact: a person handles it
- AaKAKGGri1fEi6AzsH91 in YashSoni998265/cron-parser: .github/workflows/documentation.yml: has a SECURITY impact: a person handles it
- AaKAKGHii1fEi6AzsH-I in YashSoni998265/cron-parser: benchmarks/index.ts: outside allowed_paths
- AaKAKGHii1fEi6AzsH-J in YashSoni998265/cron-parser: benchmarks/index.ts: outside allowed_paths
- AaKAKGHki1fEi6AzsH-L in YashSoni998265/cron-parser: benchmarks/pattern.ts: outside allowed_paths
- AaKAKGHki1fEi6AzsH-M in YashSoni998265/cron-parser: benchmarks/pattern.ts: outside allowed_paths
- AaKAKGHji1fEi6AzsH-K in YashSoni998265/cron-parser: benchmarks/version-manager.ts: has a SECURITY impact: a person handles it
- AaKAKGGri1fEi6AzsH92 in YashSoni998265/cron-parser: .github/workflows/push.yml: has a SECURITY impact: a person handles it
