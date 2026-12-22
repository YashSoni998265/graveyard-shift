Graveyard Shift fixes 2 SonarQube issues in `src/middleware/body-limit/index.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5FOJ7EgO8WEZdLm` typescript:S7733, line 103: "body" is not allowed when method is "GET".
- `AaKTD5FOJ7EgO8WEZdLl` typescript:S7773, line 72: Prefer `Number.parseInt` over `parseInt`.

### The proof: planted bugs caught

Stryker planted small bugs on line 72, 103 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **5 of 6** |
| After the new tests (commit 1) | **6 of 6** |
| After the fix, on the lines it changed | **6 of 6** |

### Tests added

- `src/middleware/body-limit/index.test.ts`: +16 / -0 lines

### Check it yourself in 30 seconds

1. In `src/middleware/body-limit/index.ts`, line 72, change `'0'` to `""`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/middleware/body-limit/index.test.ts`: it fails (the old tests missed this bug; a new test catches it), because `Body Limit Middleware > Transfer-Encoding and Content-Length headers > should treat an empty Content-Length value as 0` catches the bug.
3. Undo the edit: `git checkout -- src/middleware/body-limit/index.ts`.

### Commits

- `703ca01c` test(src/middleware/body-limit/index.ts): catch 1 surviving mutants
- `054734e8` fix(src/middleware/body-limit/index.ts): SonarQube issues AaKTD5FOJ7EgO8WEZdLm, AaKTD5FOJ7EgO8WEZdLl

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
