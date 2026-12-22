Graveyard Shift fixes 2 SonarQube issues in `packages/loot-core/src/server/spreadsheet/globals.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-PQa4-zqrQvUEC4` typescript:S7773, line 5: Prefer `Number.parseFloat` over `parseFloat`.
- `AaKAK-PQa4-zqrQvUEC5` typescript:S7773, line 6: Prefer `Number.isNaN` over `isNaN`.

### The proof: planted bugs caught

Stryker planted small bugs on line 5-6 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **2 of 2** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **2 of 2** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/server/spreadsheet/globals.ts`, line 6, change `Number.isNaN(parsed)` to `true`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/server/main.test.ts`: it fails, because `Budgets > budget is successfully loaded` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/server/spreadsheet/globals.ts`.

### Commits

- `32156d145` fix(src/server/spreadsheet/globals.ts): SonarQube issues AaKAK-PQa4-zqrQvUEC4, AaKAK-PQa4-zqrQvUEC5

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
