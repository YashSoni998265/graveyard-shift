Graveyard Shift fixes 1 SonarQube issue in `packages/loot-core/src/server/migrate/migrations.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAK-Pwa4-zqrQvUEC8` typescript:S7773, line 43: Prefer `Number.parseInt` over `parseInt`.

### The proof: planted bugs caught

Stryker planted small bugs on line 43 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **2 of 3** |
| After the new tests (commit 1) | **3 of 3** |
| After the fix, on the lines it changed | **3 of 3** |

### Tests added

- `packages/loot-core/src/server/migrate/migrations.test.ts`: +10 / -0 lines

### Check it yourself in 30 seconds

1. In `packages/loot-core/src/server/migrate/migrations.ts`, line 43, change `/^(\d)+/` to `/(\d)+/`.
2. Run `cd packages/loot-core && ENV=node corepack yarn vitest --run src/server/migrate/migrations.test.ts`: it fails (the old tests missed this bug; a new test catches it), because `Migrations > getMigrationId rejects names that do not start with digits` catches the bug.
3. Undo the edit: `git checkout -- packages/loot-core/src/server/migrate/migrations.ts`.

### Commits

- `3c8b1f081` test(src/server/migrate/migrations.ts): catch 1 surviving mutants
- `1c024a966` fix(src/server/migrate/migrations.ts): SonarQube issues AaKAK-Pwa4-zqrQvUEC8

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
