Graveyard Shift fixes 6 SonarQube issues in `src/jsx/hooks/index.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKTD5C0J7EgO8WEZdLU` typescript:S9383, line 110: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be explicitly marked as ignored with the `void` operator. A rejection handler that is not a function will be ignored.
- `AaKTD5C0J7EgO8WEZdLW` typescript:S9383, line 173: An array of Promises may be unintentional. Consider handling the promises' fulfillment or rejection with Promise.all or similar, or explicitly marking the expression as ignored with the `void` operator.
- `AaKTD5C0J7EgO8WEZdLX` typescript:S9383, line 213-236: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be explicitly marked as ignored with the `void` operator.
- `AaKTD5C0J7EgO8WEZdLY` typescript:S9383, line 231: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be explicitly marked as ignored with the `void` operator.
- `AaKTD5C0J7EgO8WEZdLZ` typescript:S9383, line 238: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be explicitly marked as ignored with the `void` operator.
- `AaKTD5C0J7EgO8WEZdLV` typescript:S9383, line 115: An array of Promises may be unintentional. Consider handling the promises' fulfillment or rejection with Promise.all or similar, or explicitly marking the expression as ignored with the `void` operator.

### The proof: planted bugs caught

Stryker planted small bugs on line 110, 115, 173, 213-236, 238 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **32 of 38** |
| After the new tests (commit 1) | **41 of 41** |
| After the fix, on the lines it changed | **7 of 7** |

### Tests added

- `src/jsx/hooks/dom.test.tsx`: +147 / -0 lines

### Check it yourself in 30 seconds

1. In `src/jsx/hooks/index.ts`, line 231, change `false` to `true`.
2. Run `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts src/jsx/hooks/dom.test.tsx`: it fails (the old tests missed this bug; a new test catches it), because `Hooks > useDeferredValue() > applies the deferred value when nothing suspends` catches the bug.
3. Undo the edit: `git checkout -- src/jsx/hooks/index.ts`.

### Commits

- `19534259` test(src/jsx/hooks/index.ts): catch 6 surviving mutants
- `862385e4` fix(src/jsx/hooks/index.ts): SonarQube issues AaKTD5C0J7EgO8WEZdLU, AaKTD5C0J7EgO8WEZdLW, AaKTD5C0J7EgO8WEZdLX, AaKTD5C0J7EgO8WEZdLY, AaKTD5C0J7EgO8WEZdLZ, AaKTD5C0J7EgO8WEZdLV

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
