Graveyard Shift fixes 1 SonarQube issue in `packages/loot-core/src/server/transactions/import/qif2json.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-Oba4-zqrQvUECy` typescript:S7773, line 100: Prefer `Number.parseFloat` over `parseFloat`.

### The proof: planted bugs caught

Stryker planted small bugs on line 100 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **0 of 1** |
| After the new tests (commit 1) | **1 of 1** |
| After the fix, on the lines it changed | **1 of 1** |

### Tests added

- `packages/loot-core/src/server/transactions/import/qif2json.test.ts`: +30 / -0 lines

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/server/transactions/import/qif2json.ts`, line 100, change `line.substring(1)` to `line`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/server/transactions/import/qif2json.test.ts`: it fails (the old tests missed this bug; a new test catches it), because `qif2json > parses split lines into divisions with numeric amounts` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/server/transactions/import/qif2json.ts`.

### Commits

- `82633b5d5` test(src/server/transactions/import/qif2json.ts): catch 1 surviving mutants
- `6c2c465bc` fix(src/server/transactions/import/qif2json.ts): SonarQube issues AaKAK-Oba4-zqrQvUECy

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
