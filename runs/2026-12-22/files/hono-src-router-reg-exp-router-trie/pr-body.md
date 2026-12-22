Graveyard Shift fixes 1 SonarQube issue in `src/router/reg-exp-router/trie.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5G7J7EgO8WEZdLv` typescript:S8786, line 29: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.

### The proof: planted bugs caught

Stryker planted small bugs on line 29 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **4 of 5** |
| After the new tests (commit 1) | **5 of 5** |
| After the fix, on the lines it changed | **5 of 5** |

### Tests added

- `src/router/reg-exp-router/trie.test.ts`: +25 / -0 lines

### Check it yourself in 30 seconds

1. In `src/router/reg-exp-router/trie.ts`, line 29, change `/\{(?:[^{}]|\{[\d,]+\}|\{)+\}/g` to `/\{(?:[^{}]|\{[\d,]+\}|\{)\}/g`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/router/reg-exp-router/prepared-router.test.ts`: it fails, because `PreparedRegExpRouter > Common > Trailing wildcard after a pattern label > GET /user/123/profile with the default pattern` catches the bug.
3. Undo the edit: `git checkout -- src/router/reg-exp-router/trie.ts`.

### Commits

- `2fa1a97c` test(src/router/reg-exp-router/trie.ts): catch 1 surviving mutants
- `f82ebca5` fix(src/router/reg-exp-router/trie.ts): SonarQube issues AaKTD5G7J7EgO8WEZdLv

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
