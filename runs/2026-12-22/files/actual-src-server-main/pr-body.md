Graveyard Shift fixes 1 SonarQube issue in `packages/loot-core/src/server/main.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-Qia4-zqrQvUEDQ` typescript:S8786, line 104: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.

### The proof: planted bugs caught

Stryker planted small bugs on line 104 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **3 of 3** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **4 of 4** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/server/main.ts`, line 104, change `''` to `"Stryker was here!"`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/server/main.test.ts`: it fails, because `Budgets > budget is successfully loaded` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/server/main.ts`.

### Commits

- `9d7394230` fix(src/server/main.ts): SonarQube issues AaKAK-Qia4-zqrQvUEDQ

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
