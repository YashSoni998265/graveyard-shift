Graveyard Shift fixes 2 SonarQube issues in `packages/loot-core/src/server/budget/base.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-Nla4-zqrQvUECq` typescript:S7773, line 155: Prefer `Number.parseInt` over `parseInt`.
- `AaKAK-Nla4-zqrQvUECr` typescript:S7773, line 413: Prefer `Number.parseInt` over `parseInt`.

### The proof: planted bugs caught

Stryker planted small bugs on line 155, 413 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **4 of 4** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **4 of 4** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/server/budget/base.ts`, line 155, change `'-'` to `""`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/server/main.test.ts`: it fails, because `Budget > resetting the budget cache computes each cell at most once` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/server/budget/base.ts`.

### Commits

- `2e3c94d4a` fix(src/server/budget/base.ts): SonarQube issues AaKAK-Nla4-zqrQvUECq, AaKAK-Nla4-zqrQvUECr

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
