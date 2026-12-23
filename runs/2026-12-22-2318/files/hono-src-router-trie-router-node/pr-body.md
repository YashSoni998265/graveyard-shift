Graveyard Shift fixes 1 SonarQube issue in `src/router/trie-router/node.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5G-J7EgO8WEZdLw` typescript:S1751, line 180-186: Invalid loop. Its body allows only one iteration.

### The proof: planted bugs caught

Stryker planted small bugs on line 180-186 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **6 of 6** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **5 of 5** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `src/router/trie-router/node.ts`, line 182, change `[]` to `["Stryker was here"]`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/router/smart-router/router.test.ts`: it fails, because `SmartRouter > Common > Capture complex multiple directories > GET /part1/middle-b/latest` catches the bug.
3. Undo the edit: `git checkout -- src/router/trie-router/node.ts`.

### Commits

- `6203ec84` fix(src/router/trie-router/node.ts): SonarQube issues AaKTD5G-J7EgO8WEZdLw

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
