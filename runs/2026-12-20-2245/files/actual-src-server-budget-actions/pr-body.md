Graveyard Shift fixes 2 SonarQube issues in `packages/loot-core/src/server/budget/actions.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-OBa4-zqrQvUECt` typescript:S2871, line 820: Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically.
- `AaKAK-OBa4-zqrQvUECs` typescript:S7773, line 63: Prefer `Number.parseInt` over `parseInt`.

### The proof: planted bugs caught

Stryker planted small bugs on line 63, 804-827 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **18 of 20** |
| After the new tests (commit 1) | **20 of 20** |
| After the fix, on the lines it changed | **3 of 3** |

### Tests added

- `packages/loot-core/src/server/budget/actions.test.ts`: +28 / -2 lines

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/server/budget/actions.ts`, line 819, change `m > month` to `m >= month`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/server/budget/actions.test.ts`: it fails (the old tests missed this bug; a new test catches it), because `copyUntilYearEnd > writes future months in chronological order even if months were created out of order` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/server/budget/actions.ts`.

### Commits

- `258395212` test(src/server/budget/actions.ts): catch 2 surviving mutants
- `78c780561` fix(src/server/budget/actions.ts): SonarQube issues AaKAK-OBa4-zqrQvUECt, AaKAK-OBa4-zqrQvUECs

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
