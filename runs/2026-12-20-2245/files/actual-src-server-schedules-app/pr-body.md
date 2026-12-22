Graveyard Shift fixes 2 SonarQube issues in `packages/loot-core/src/server/schedules/app.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-POa4-zqrQvUEC2` typescript:S2871, line 76: Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically.
- `AaKAK-POa4-zqrQvUEC3` typescript:S2871, line 77: Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically.

### The proof: planted bugs caught

Stryker planted small bugs on line 76-77 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **2 of 2** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **4 of 4** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/server/schedules/app.ts`, line 76, change `(a, b) => a.localeCompare(b)` to `() => undefined`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/server/schedules/app.test.ts`: it fails, because `schedule app > utility > areConditionValuesEqual matches nested objects regardless of key order` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/server/schedules/app.ts`.

### Commits

- `fa369a07d` fix(src/server/schedules/app.ts): SonarQube issues AaKAK-POa4-zqrQvUEC2, AaKAK-POa4-zqrQvUEC3

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
