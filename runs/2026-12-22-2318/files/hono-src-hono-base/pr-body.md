Graveyard Shift fixes 1 SonarQube issue in `src/hono-base.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5HEJ7EgO8WEZdLx` typescript:S2201, line 228-248: Consider using "forEach" instead of "map" as its return value is not being used here.

### The proof: planted bugs caught

Stryker planted small bugs on line 228-248 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **13 of 13** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **0 of 0** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `src/hono-base.ts`, line 239, change `[]` to `["Stryker was here"]`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/hono.test.ts`: it fails, because `Error handle > Should use the sub-app onError for a non-Error throw` catches the bug.
3. Undo the edit: `git checkout -- src/hono-base.ts`.

### Commits

- `d7945ad5` fix(src/hono-base.ts): SonarQube issues AaKTD5HEJ7EgO8WEZdLx

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
