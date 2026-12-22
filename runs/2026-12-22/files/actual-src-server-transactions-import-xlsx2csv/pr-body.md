Graveyard Shift fixes 1 SonarQube issue in `packages/loot-core/src/server/transactions/import/xlsx2csv.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-O3a4-zqrQvUEC1` typescript:S8786, line 40: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.

### The proof: planted bugs caught

Stryker planted small bugs on line 40 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **2 of 6** |
| After the new tests (commit 1) | **6 of 6** |
| After the fix, on the lines it changed | **36 of 36** |

### Tests added

- `packages/loot-core/src/server/transactions/import/xlsx2csv.test.ts`: +18 / -0 lines

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/server/transactions/import/xlsx2csv.ts`, line 49, change `']'` to `""`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/server/transactions/import/xlsx2csv.test.ts`: it fails, because `xlsx2csv > ignores d and y in quoted text and in [colors] of number formats` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/server/transactions/import/xlsx2csv.ts`.

### Commits

- `bc4f6710a` test(src/server/transactions/import/xlsx2csv.ts): catch 4 surviving mutants
- `5c1471821` fix(src/server/transactions/import/xlsx2csv.ts): SonarQube issues AaKAK-O3a4-zqrQvUEC1

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
