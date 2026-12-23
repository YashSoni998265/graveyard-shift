Graveyard Shift fixes 12 SonarQube issues in `packages/loot-core/src/shared/months.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-RJa4-zqrQvUEDv` typescript:S7773, line 117: Prefer `Number.parseInt` over `parseInt`.
- `AaKAK-RJa4-zqrQvUEDw` typescript:S7773, line 150: Prefer `Number.parseInt` over `parseInt`.
- `AaKAK-RJa4-zqrQvUED0` typescript:S7773, line 437: Prefer `Number.parseInt` over `parseInt`.
- `AaKAK-RJa4-zqrQvUEDy` typescript:S7773, line 271: Prefer `Number.parseInt` over `parseInt`.
- `AaKAK-RJa4-zqrQvUEDp` typescript:S7773, line 71: Prefer `Number.parseInt` over `parseInt`.
- `AaKAK-RJa4-zqrQvUEDq` typescript:S7773, line 71: Prefer `Number.parseInt` over `parseInt`.
- `AaKAK-RJa4-zqrQvUEDr` typescript:S7773, line 71: Prefer `Number.parseInt` over `parseInt`.
- `AaKAK-RJa4-zqrQvUEDs` typescript:S7773, line 73: Prefer `Number.parseInt` over `parseInt`.
- `AaKAK-RJa4-zqrQvUEDt` typescript:S7773, line 73: Prefer `Number.parseInt` over `parseInt`.
- `AaKAK-RJa4-zqrQvUEDu` typescript:S7773, line 75: Prefer `Number.parseInt` over `parseInt`.
- `AaKAK-RJa4-zqrQvUEDx` typescript:S7773, line 270: Prefer `Number.parseInt` over `parseInt`.
- `AaKAK-RJa4-zqrQvUEDz` typescript:S7773, line 389: Prefer `Number.parseInt` over `parseInt`.

### The proof: planted bugs caught

Stryker planted small bugs on line 13-82, 113-122, 144-156, 270-271, 389, 433-442 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **21 of 45** |
| After the new tests (commit 1) | **41 of 45** |
| After the fix, on the lines it changed | **6 of 6** |

### Tests added

- `packages/loot-core/src/shared/months.test.ts`: +65 / -0 lines

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/shared/months.ts`, line 120, change `'yyyy-MM-dd'` to `""`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/shared/months.test.ts`: it fails (the old tests missed this bug; a new test catches it), because `weekFromDate returns the first day of the week for the given week start` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/shared/months.ts`.

### Commits

- `cdcb07332` test(src/shared/months.ts): catch 20 surviving mutants
- `a8f97bb4d` fix(src/shared/months.ts): SonarQube issues AaKAK-RJa4-zqrQvUEDv, AaKAK-RJa4-zqrQvUEDw, AaKAK-RJa4-zqrQvUED0, AaKAK-RJa4-zqrQvUEDy, AaKAK-RJa4-zqrQvUEDp, AaKAK-RJa4-zqrQvUEDq, AaKAK-RJa4-zqrQvUEDr, AaKAK-RJa4-zqrQvUEDs, AaKAK-RJa4-zqrQvUEDt, AaKAK-RJa4-zqrQvUEDu, AaKAK-RJa4-zqrQvUEDx, AaKAK-RJa4-zqrQvUEDz

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
