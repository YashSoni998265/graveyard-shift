Graveyard Shift fixes 1 SonarQube issue in `src/CronFileParser.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAKGHJi1fEi6AzsH96` typescript:S8786, line 60: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.

### The proof: planted bugs caught

Stryker planted small bugs on line 60 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **9 of 10** |
| After the new tests (commit 1) | **10 of 10** |
| After the fix, on the lines it changed | **12 of 12** |

### Tests added

- `tests/CronFileParser.test.ts`: +12 / -0 lines

### Check it yourself in 30 seconds

1. In `src/CronFileParser.ts`, line 60, change `/^([^\s=]+)\s*=\s*(?!\s)(.*)$/` to `/^([^\s=]+)\s=\s*(?!\s)(.*)$/`.
2. Run `TZ=UTC npx jest tests/CronFileParser.test.ts`: it fails, because `CronFileParser variable detection splits a variable at the first =` catches the bug.
3. Undo the edit: `git checkout -- src/CronFileParser.ts`.

### Commits

- `c8cb890` test(src/CronFileParser.ts): catch 1 surviving mutants
- `5aefcb9` fix(src/CronFileParser.ts): SonarQube issues AaKAKGHJi1fEi6AzsH96

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
