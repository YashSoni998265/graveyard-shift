Graveyard Shift fixes 13 SonarQube issues in `src/CronExpressionParser.ts`, after proving with planted bugs (mutation testing, Stryker) that the tests catch a mistake on every line it changes.

### The issues

- `AaKAKGHhi1fEi6AzsH-G` typescript:S7773, line 586: Prefer `Number.NaN` over `NaN`.
- `AaKAKGHhi1fEi6AzsH97` typescript:S7773, line 293: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH98` typescript:S7773, line 294: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH99` typescript:S7773, line 295: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH9-` typescript:S7773, line 308: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH9_` typescript:S7773, line 309: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH-A` typescript:S7773, line 316: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH-E` typescript:S7773, line 536: Prefer `Number.isNaN` over `isNaN`.
- `AaKAKGHhi1fEi6AzsH-H` typescript:S7773, line 612: Prefer `Number.isNaN` over `isNaN`.
- `AaKAKGHhi1fEi6AzsH-B` typescript:S7773, line 463: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH-C` typescript:S7773, line 519: Prefer `Number.isNaN` over `isNaN`.
- `AaKAKGHhi1fEi6AzsH-D` typescript:S7773, line 519: Prefer `Number.isNaN` over `isNaN`.
- `AaKAKGHhi1fEi6AzsH-F` typescript:S7773, line 580: Prefer `Number.isNaN` over `isNaN`.

### The proof: planted bugs caught

Stryker planted small bugs on line 290-331, 456-473, 519, 536, 580, 586, 612 and ran the tests against each one.

| When | Planted bugs the tests caught |
| --- | --- |
| Before (the tests as they were) | **110 of 128** |
| After the new tests (commit 1) | **128 of 128** |
| After the fix, on the lines it changed | **37 of 37** |

### Tests added

- `tests/CronExpressionParser.test.ts`: +156 / -0 lines

### Check it yourself in 30 seconds

1. In `src/CronExpressionParser.ts`, line 580, change `+val` to `-val`.
2. Run `TZ=UTC npx jest tests/CronExpressionParser.test.ts`: it fails (the old tests missed this bug; a new test catches it), because `CronExpressionParser how the parser reads its tokens every range bound and a plain number are checked with isNaN as written` catches the bug.
3. Undo the edit: `git checkout -- src/CronExpressionParser.ts`.

### Commits

- `f17a7d6` test(src/CronExpressionParser.ts): catch 18 surviving mutants
- `1f9b3fa` fix(src/CronExpressionParser.ts): SonarQube issues AaKAKGHhi1fEi6AzsH-G, AaKAKGHhi1fEi6AzsH97, AaKAKGHhi1fEi6AzsH98, AaKAKGHhi1fEi6AzsH99, AaKAKGHhi1fEi6AzsH9-, AaKAKGHhi1fEi6AzsH9_, AaKAKGHhi1fEi6AzsH-A, AaKAKGHhi1fEi6AzsH-E, AaKAKGHhi1fEi6AzsH-H, AaKAKGHhi1fEi6AzsH-B, AaKAKGHhi1fEi6AzsH-C, AaKAKGHhi1fEi6AzsH-D, AaKAKGHhi1fEi6AzsH-F

Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this pull request. Nothing is ever force-pushed.

_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label `graveyard:ready` means the checks and SonarQube's quality gate passed on the head commit._
