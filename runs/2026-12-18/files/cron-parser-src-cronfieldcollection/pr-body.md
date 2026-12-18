Graveyard Shift fixes 1 SonarQube issue in `src/CronFieldCollection.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAKGGxi1fEi6AzsH94` typescript:S7773, line 168: Prefer `Number.parseInt` over `parseInt`.

### The proof: planted bugs caught

Stryker planted small bugs on line 168 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **7 of 7** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **7 of 7** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `src/CronFieldCollection.ts`, line 168, change `!(Number.parseInt(dayOfMonth.values[0] as string, 10) <= longestMonth)` to `Number.parseInt(dayOfMonth.values[0] as string, 10) <= longestMonth`.
2. Run `TZ=UTC npx jest tests/CronExpressionParser.test.ts`: it fails, because `CronExpressionParser invalid expression wildcard as a whole item still parses - */15 * * * *` catches the bug.
3. Undo the edit: `git checkout -- src/CronFieldCollection.ts`.

### Commits

- `ee3f233` fix(src/CronFieldCollection.ts): SonarQube issues AaKAKGGxi1fEi6AzsH94

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
