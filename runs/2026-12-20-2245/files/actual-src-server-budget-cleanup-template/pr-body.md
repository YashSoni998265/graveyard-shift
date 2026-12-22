Graveyard Shift fixes 2 SonarQube issues in `packages/loot-core/src/server/budget/cleanup-template.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-NPa4-zqrQvUECo` typescript:S7773, line 27: Prefer `Number.parseInt` over `parseInt`.
- `AaKAK-NPa4-zqrQvUECp` typescript:S7773, line 161: Prefer `Number.parseInt` over `parseInt`.

### The proof: planted bugs caught

Stryker planted small bugs on line 27, 161 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **0 of 4** |
| After the new tests (commit 1) | **4 of 4** |
| After the fix, on the lines it changed | **4 of 4** |

### Tests added

- `packages/loot-core/src/server/budget/cleanup-template.test.ts`: +109 / -0 lines

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/server/budget/cleanup-template.ts`, line 27, change `'-'` to `""`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/server/budget/cleanup-template.test.ts`: it fails (the old tests missed this bug; a new test catches it), because `cleanupTemplate - overspending rollover month lookup > does not cover group overspend that rolls over in this month` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/server/budget/cleanup-template.ts`.

### Commits

- `bd18d96b2` test(src/server/budget/cleanup-template.ts): catch 4 surviving mutants
- `9211d3051` fix(src/server/budget/cleanup-template.ts): SonarQube issues AaKAK-NPa4-zqrQvUECo, AaKAK-NPa4-zqrQvUECp

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
