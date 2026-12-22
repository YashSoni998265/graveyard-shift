Graveyard Shift fixes 2 SonarQube issues in `src/jsx/dom/render.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5CdJ7EgO8WEZdLO` typescript:S9383, line 634: An array of Promises may be unintentional. Consider handling the promises' fulfillment or rejection with Promise.all or similar, or explicitly marking the expression as ignored with the `void` operator.
- `AaKTD5CdJ7EgO8WEZdLP` typescript:S9383, line 920-922: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be explicitly marked as ignored with the `void` operator.

### The proof: planted bugs caught

Stryker planted small bugs on line 634, 920-922 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **5 of 5** |
| After the new tests (commit 1) | no new tests needed |
| After the fix, on the lines it changed | **0 of 0** |

### Tests added

None: the tests already caught every planted bug, so this pull request is the fix alone.

### Check it yourself in 30 seconds

1. In `src/jsx/dom/render.ts`, line 921, change `updateSync(context, node)` to `;`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/jsx/hooks/dom.test.tsx`: it fails, because `Hooks > useDeferredValue() > applies the deferred value when nothing suspends` catches the bug.
3. Undo the edit: `git checkout -- src/jsx/dom/render.ts`.

### Commits

- `2a42f258` fix(src/jsx/dom/render.ts): SonarQube issues AaKTD5CdJ7EgO8WEZdLO, AaKTD5CdJ7EgO8WEZdLP

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
