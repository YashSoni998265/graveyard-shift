Graveyard Shift fixes 1 SonarQube issue in `src/fields/CronField.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAKGGvi1fEi6AzsH93` typescript:S7737, line 95: Do not use an object literal as default for parameter `options`.

### The proof: planted bugs caught

Stryker planted small bugs on line 95 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **1 of 2** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **3 of 3** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `src/fields/CronField.ts`, line 106, change `''` to `"Stryker was here!"`.
2. Run `TZ=UTC npx jest tests/CronExpression.test.ts`: it fails, because `CronExpression stringify stringify cron expression with extended day of week range (0,7)` catches the bug.
3. Undo the edit: `git checkout -- src/fields/CronField.ts`.

### Commits

- `70a2e41` fix(src/fields/CronField.ts): SonarQube issues AaKAKGGvi1fEi6AzsH93

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
