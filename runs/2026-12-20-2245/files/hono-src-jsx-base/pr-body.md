Graveyard Shift fixes 2 SonarQube issues in `src/jsx/base.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5C5J7EgO8WEZdLa` typescript:S2871, line 490: Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically.
- `AaKTD5C5J7EgO8WEZdLb` typescript:S2871, line 491: Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically.

### The proof: planted bugs caught

Stryker planted small bugs on line 490-491 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **0 of 2** |
| After the new tests (commit 1) | **2 of 2** |
| After the fix, on the lines it changed | **4 of 4** |

### Tests added

- `src/jsx/base.test.tsx`: +13 / -1 lines

### Check it yourself in 30 seconds

1. In `src/jsx/base.ts`, line 490, change `(x, y) => x.localeCompare(y)` to `() => undefined`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/jsx/base.test.tsx`: it fails, because `shallowEqual > should ignore key order when children are empty on both sides` catches the bug.
3. Undo the edit: `git checkout -- src/jsx/base.ts`.

### Commits

- `1ef01f82` test(src/jsx/base.ts): catch 2 surviving mutants
- `0acfa529` fix(src/jsx/base.ts): SonarQube issues AaKTD5C5J7EgO8WEZdLa, AaKTD5C5J7EgO8WEZdLb

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
