Graveyard Shift fixes 2 SonarQube issues in `src/jsx/children.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5C6J7EgO8WEZdLc` typescript:S7727, line 7: Do not pass function `fn` directly to `.map(…)`.
- `AaKTD5C6J7EgO8WEZdLd` typescript:S7727, line 9: Do not pass function `fn` directly to `.forEach(…)`.

### The proof: planted bugs caught

Stryker planted small bugs on line 6-7, 9 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **2 of 2** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **2 of 2** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `src/jsx/children.ts`, line 7, change `(child, index) => fn(child, index)` to `() => undefined`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/jsx/children.test.ts`: it fails, because `map > should map children` catches the bug.
3. Undo the edit: `git checkout -- src/jsx/children.ts`.

### Commits

- `6888d82c` fix(src/jsx/children.ts): SonarQube issues AaKTD5C6J7EgO8WEZdLc, AaKTD5C6J7EgO8WEZdLd

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
