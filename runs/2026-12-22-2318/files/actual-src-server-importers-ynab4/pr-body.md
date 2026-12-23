Graveyard Shift fixes 3 SonarQube issues in `packages/loot-core/src/server/importers/ynab4.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-QQa4-zqrQvUEDI` typescript:S8786, line 511: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.
- `AaKAK-QQa4-zqrQvUEDH` typescript:S8786, line 473: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.
- `AaKAK-QQa4-zqrQvUEDG` typescript:S7773, line 389: Prefer `Number.parseInt` over `parseInt`.

### The proof: planted bugs caught

Stryker planted small bugs on line 389, 473, 511 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **8 of 8** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **7 of 7** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/server/importers/ynab4.ts`, line 473, change `'/'` to `""`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/server/main.test.ts`: it fails, because `Budgets > budget is successfully loaded` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/server/importers/ynab4.ts`.

### Commits

- `ba51f5a47` fix(src/server/importers/ynab4.ts): SonarQube issues AaKAK-QQa4-zqrQvUEDI, AaKAK-QQa4-zqrQvUEDH, AaKAK-QQa4-zqrQvUEDG

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
