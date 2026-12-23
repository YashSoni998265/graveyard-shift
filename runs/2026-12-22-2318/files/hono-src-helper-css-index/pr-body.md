Graveyard Shift fixes 1 SonarQube issue in `src/helper/css/index.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5E9J7EgO8WEZdLj` typescript:S9383, line 163: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be explicitly marked as ignored with the `void` operator.

### The proof: planted bugs caught

Stryker planted small bugs on line 163 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **1 of 1** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **0 of 0** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `src/helper/css/index.ts`, line 163, change `Object.assign(promise, cssClassName)` to `;`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/jsx/dom/css.test.tsx`: it fails, because `Style and css for jsx/dom > <Style />` catches the bug.
3. Undo the edit: `git checkout -- src/helper/css/index.ts`.

### Commits

- `9abd1512` fix(src/helper/css/index.ts): SonarQube issues AaKTD5E9J7EgO8WEZdLj

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
