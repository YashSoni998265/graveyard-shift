Graveyard Shift fixes 1 SonarQube issue in `packages/loot-core/src/server/aql/compiler.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-MYa4-zqrQvUECc` typescript:S7773, line 24: Prefer `Number.parseInt` over `parseInt`.

### The proof: planted bugs caught

Stryker planted small bugs on line 24 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **1 of 1** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **1 of 1** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/server/aql/compiler.ts`, line 24, change `''` to `"Stryker was here!"`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/server/transactions/transaction-rules.test.ts`: it fails, because `Transaction rules > transactions can be queried by rule` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/server/aql/compiler.ts`.

### Commits

- `171bfcfbd` fix(src/server/aql/compiler.ts): SonarQube issues AaKAK-MYa4-zqrQvUECc

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
