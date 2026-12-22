Graveyard Shift fixes 1 SonarQube issue in `src/middleware/ip-restriction/index.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5FMJ7EgO8WEZdLk` typescript:S7773, line 45: Prefer `Number.parseInt` over `parseInt`.

### The proof: planted bugs caught

Stryker planted small bugs on line 41-50 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **14 of 16** |
| After the new tests (commit 1) | **16 of 16** |
| After the fix, on the lines it changed | **0 of 0** |

### Tests added

- `src/middleware/ip-restriction/index.test.ts`: +18 / -0 lines

### Check it yourself in 30 seconds

1. In `src/middleware/ip-restriction/index.ts`, line 42, change `/^[0-9]{1,3}$/` to `/[0-9]{1,3}$/`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/middleware/ip-restriction/index.test.ts`: it fails (the old tests missed this bug; a new test catches it), because `isMatchForRule > Should throw for CIDR prefix with non-digit characters: 192.168.0.0/x24` catches the bug.
3. Undo the edit: `git checkout -- src/middleware/ip-restriction/index.ts`.

### Commits

- `798123cd` test(src/middleware/ip-restriction/index.ts): catch 2 surviving mutants
- `022259c7` fix(src/middleware/ip-restriction/index.ts): SonarQube issues AaKTD5FMJ7EgO8WEZdLk

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
