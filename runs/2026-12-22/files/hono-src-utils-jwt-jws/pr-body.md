Graveyard Shift fixes 1 SonarQube issue in `src/utils/jwt/jws.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5FsJ7EgO8WEZdLp` typescript:S8786, line 51: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.

### The proof: planted bugs caught

Stryker planted small bugs on line 51 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **6 of 6** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **8 of 8** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `src/utils/jwt/jws.ts`, line 52, change `/\s/g` to `/\S/g`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/utils/jwt/jwt.test.ts`: it fails, because `JWT > RS256 sign & verify` catches the bug.
3. Undo the edit: `git checkout -- src/utils/jwt/jws.ts`.

### Commits

- `2295849d` fix(src/utils/jwt/jws.ts): SonarQube issues AaKTD5FsJ7EgO8WEZdLp

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
