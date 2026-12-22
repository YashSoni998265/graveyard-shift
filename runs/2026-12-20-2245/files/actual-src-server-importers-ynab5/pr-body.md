Graveyard Shift fixes 4 SonarQube issues in `packages/loot-core/src/server/importers/ynab5.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-P4a4-zqrQvUEDC` typescript:S7773, line 503: Prefer `Number.parseFloat` over `parseFloat`.
- `AaKAK-P4a4-zqrQvUEDD` typescript:S7773, line 504: Prefer `Number.parseFloat` over `parseFloat`.
- `AaKAK-P4a4-zqrQvUEDE` typescript:S7773, line 506: Prefer `Number.isNaN` over `isNaN`.
- `AaKAK-P4a4-zqrQvUEDF` typescript:S7773, line 506: Prefer `Number.isNaN` over `isNaN`.

### The proof: planted bugs caught

Stryker planted small bugs on line 476-531 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **29 of 29** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **3 of 3** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/server/importers/ynab5.ts`, line 506, change `Number.isNaN(latitude) || Number.isNaN(longitude)` to `true`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/server/main.test.ts`: it fails, because `Budgets > budget is successfully loaded` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/server/importers/ynab5.ts`.

### Commits

- `743e5b270` fix(src/server/importers/ynab5.ts): SonarQube issues AaKAK-P4a4-zqrQvUEDC, AaKAK-P4a4-zqrQvUEDD, AaKAK-P4a4-zqrQvUEDE, AaKAK-P4a4-zqrQvUEDF

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
