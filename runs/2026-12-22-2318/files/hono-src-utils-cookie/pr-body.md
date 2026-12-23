Graveyard Shift fixes 1 SonarQube issue in `src/utils/cookie.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5GHJ7EgO8WEZdLq` typescript:S7767, line 224: Use `Math.trunc` instead of `| 0`.

### The proof: planted bugs caught

Stryker planted small bugs on line 224 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **1 of 1** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **1 of 1** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `src/utils/cookie.ts`, line 224, change ```; Max-Age=${Math.trunc(opt.maxAge)}``` to ``````.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/helper/cookie/index.test.ts`: it fails, because `Cookie Middleware > Set cookie > Complex pattern` catches the bug.
3. Undo the edit: `git checkout -- src/utils/cookie.ts`.

### Commits

- `b37c557f` fix(src/utils/cookie.ts): SonarQube issues AaKTD5GHJ7EgO8WEZdLq

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
