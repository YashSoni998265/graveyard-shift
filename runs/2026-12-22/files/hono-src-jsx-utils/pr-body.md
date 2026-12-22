Graveyard Shift fixes 1 SonarQube issue in `src/jsx/utils.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5AGJ7EgO8WEZdLM` typescript:S5850, line 21: Group parts of the regex together to make the intended operator precedence explicit.

### Not fixed

Planned tonight, but the fix did not change their lines, so this pull request does not claim them:

- `AaKTD5AHJ7EgO8WEZdLN` typescript:S2310, line 148: Remove this assignment of "i". (the fix did not change line 148)

### The proof: planted bugs caught

Stryker planted small bugs on line 21, 148 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **3 of 5** |
| After the new tests (commit 1) | **5 of 5** |
| After the fix, on the lines it changed | **7 of 7** |

### Tests added

- `src/jsx/utils.test.ts`: +11 / -0 lines

### Check it yourself in 30 seconds

1. In `src/jsx/utils.ts`, line 150, change `end + 1` to `end - 1`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/jsx/utils.test.ts`: it fails (the old tests missed this bug; a new test catches it), because `styleObjectForEach > Should skip values containing ";" to prevent CSS injection > keeps CSS-safe edge case — asterisk right after a closed comment` catches the bug.
3. Undo the edit: `git checkout -- src/jsx/utils.ts`.

### Commits

- `82cc8c53` test(src/jsx/utils.ts): catch 2 surviving mutants
- `b6e7f7fb` fix(src/jsx/utils.ts): SonarQube issues AaKTD5AGJ7EgO8WEZdLM

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
