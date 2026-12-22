Graveyard Shift fixes 1 SonarQube issue in `packages/loot-core/src/shared/rules.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-RCa4-zqrQvUEDn` typescript:S7773, line 200: Prefer `Number.parseFloat` over `parseFloat`.

### The proof: planted bugs caught

Stryker planted small bugs on line 200 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **2 of 3** |
| After the new tests (commit 1) | **3 of 3** |
| After the fix, on the lines it changed | **3 of 3** |

### Tests added

- `packages/loot-core/src/shared/rules.test.ts`: +31 / -1 lines

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/shared/rules.ts`, line 200, change `item.value && Number.parseFloat(item.value)` to `true`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/shared/rules.test.ts`: it fails, because `rules > unparse > should convert a fixed-percent split amount value to a number` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/shared/rules.ts`.

### Commits

- `c14dddfed` test(src/shared/rules.ts): catch 1 surviving mutants
- `bc3358370` fix(src/shared/rules.ts): SonarQube issues AaKAK-RCa4-zqrQvUEDn

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
