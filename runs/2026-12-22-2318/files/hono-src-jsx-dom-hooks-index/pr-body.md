Graveyard Shift fixes 1 SonarQube issue in `src/jsx/dom/hooks/index.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5CfJ7EgO8WEZdLQ` typescript:S9383, line 63-65: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be explicitly marked as ignored with the `void` operator.

### The proof: planted bugs caught

Stryker planted small bugs on line 63-65 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **2 of 2** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **0 of 0** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `src/jsx/dom/hooks/index.ts`, line 64, change `setOptimisticState(state)` to `;`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/jsx/dom/hooks/index.test.tsx`: it fails, because `Hooks > useOptimistic > should return updated state` catches the bug.
3. Undo the edit: `git checkout -- src/jsx/dom/hooks/index.ts`.

### Commits

- `e923b9d8` fix(src/jsx/dom/hooks/index.ts): SonarQube issues AaKTD5CfJ7EgO8WEZdLQ

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
