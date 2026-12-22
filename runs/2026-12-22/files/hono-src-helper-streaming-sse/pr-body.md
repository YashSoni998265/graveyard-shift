Graveyard Shift fixes 2 SonarQube issues in `src/helper/streaming/sse.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5ELJ7EgO8WEZdLh` typescript:S9383, line 67: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be explicitly marked as ignored with the `void` operator.
- `AaKTD5ELJ7EgO8WEZdLi` typescript:S9383, line 98: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be explicitly marked as ignored with the `void` operator.

### The proof: planted bugs caught

Stryker planted small bugs on line 67, 98 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **2 of 2** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **0 of 0** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `src/helper/streaming/sse.ts`, line 67, change `stream.close()` to `;`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/middleware/compress/index.test.ts`: it fails, because `Compress Middleware > Streaming Responses > should not compress server-sent events` catches the bug.
3. Undo the edit: `git checkout -- src/helper/streaming/sse.ts`.

### Commits

- `80fb9592` fix(src/helper/streaming/sse.ts): SonarQube issues AaKTD5ELJ7EgO8WEZdLh, AaKTD5ELJ7EgO8WEZdLi

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
