# Task A: strengthen the tests for `src/CronExpression.ts`

You are the Writer of Graveyard Shift, working unattended in this repository (the package folder is `.`).
Nobody can answer questions during this run: do the work, then stop.

Stryker planted small bugs (mutants) in `src/CronExpression.ts` on line 219, and the tests did not notice these:

- line 219, in CronExpression.#isLastWeekdayOfMonthMatch.<anonymous>: `expression.toString().charAt(0)` → `expression.toString()` (MethodExpression, Survived)

## What to do

1. Read `src/CronExpression.ts` and the tests that cover it.
2. Write tests that fail when any one of the mutants above is put in the code, and pass on the code as it is now.
   Test the exact boundary or value each mutant changes.
3. Run the tests with `TZ=UTC npx jest` and make sure they all pass.

## Rules

Code checks these after you finish; breaking one fails the task.

- Change test files only (`*.test.*`, `*.spec.*`, or files under `test/`, `tests/` or `__tests__/`). Never change
  `src/CronExpression.ts`, another source file, a config file, `package.json` or a lockfile.
- At most 300 test lines changed in total (added plus deleted).
- Each mutant above must be caught by one of the tests you add or change.
- Your tests must pass 5 runs in a row: no timing, randomness, network or shared state.
- The whole suite must still pass.
- No `Stryker disable` comments, no skipped tests, no `.only`.
- Don't commit and don't push: leave your changes in the work folder.

Finish with a short summary: the test files you changed, and which mutant each new test catches.
