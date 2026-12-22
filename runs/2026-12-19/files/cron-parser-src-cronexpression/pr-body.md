Graveyard Shift fixes 1 SonarQube issue in `src/CronExpression.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAKGHIi1fEi6AzsH95` typescript:S7773, line 219: Prefer `Number.parseInt` over `parseInt`.

### The proof: planted bugs caught

Stryker planted small bugs on line 219 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **6 of 7** |
| After the new tests (commit 1) | **7 of 7** |
| After the fix, on the lines it changed | **7 of 7** |

### Tests added

- `tests/CronExpression.test.ts`: +9 / -0 lines

### Check it yourself in 30 seconds

1. In `src/CronExpression.ts`, line 219, change `expression.toString().charAt(0)` to `expression.toString()`.
2. Run `TZ=UTC npx jest tests/CronExpression.test.ts`: it fails (the old tests missed this bug; a new test catches it), because `CronExpression includesDate uses only the first character of a last weekday expression to pick the weekday` catches the bug.
3. Undo the edit: `git checkout -- src/CronExpression.ts`.

### Commits

- `26da161` test(src/CronExpression.ts): catch 1 surviving mutants
- `88a2a4e` fix(src/CronExpression.ts): SonarQube issues AaKAKGHIi1fEi6AzsH95

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
