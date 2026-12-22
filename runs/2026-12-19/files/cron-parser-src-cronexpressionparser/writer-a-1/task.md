# Task A: strengthen the tests for `src/CronExpressionParser.ts`

You are the Writer of Graveyard Shift, working unattended in this repository (the package folder is `.`).
Nobody can answer questions during this run: do the work, then stop.

Stryker planted small bugs (mutants) in `src/CronExpressionParser.ts` on line 290-331, 456-473, 519, 536, 580, 586, 612, and the tests did not notice these:

- line 519, in CronExpressionParser.#validateRange: `!isNaN(min) && !isNaN(max)` → `true` (ConditionalExpression, Survived)
- line 519, in CronExpressionParser.#validateRange: `!isNaN(min) && !isNaN(max) && min >= constraints.min` → `!isNaN(min) && !isNaN(max) || min >= constraints.min` (LogicalOperator, Survived)
- line 519, in CronExpressionParser.#validateRange: `!isNaN(min) && !isNaN(max)` → `!isNaN(min) || !isNaN(max)` (LogicalOperator, Survived)
- line 519, in CronExpressionParser.#validateRange: `min >= constraints.min` → `true` (ConditionalExpression, Survived)
- line 580, in CronExpressionParser.#parseRange: `+val` → `-val` (UnaryOperator, Survived)
- line 586, in CronExpressionParser.#parseRange.<anonymous>: `/^\d+$/` → `/\d+$/` (Regex, Survived)
- line 586, in CronExpressionParser.#parseRange.<anonymous>: `/^\d+$/` → `/^\d+/` (Regex, Survived)
- line 292, in CronExpressionParser.#parseHashed.<anonymous>: `min && max` → `min || max` (LogicalOperator, Survived)
- line 302, in CronExpressionParser.#parseHashed.<anonymous>: `count += Math.ceil((range.max - range.min + 1) / stepNum)` → `count -= Math.ceil((range.max - range.min + 1) / stepNum)` (AssignmentOperator, Survived)
- line 302, in CronExpressionParser.#parseHashed.<anonymous>: `range.max - range.min + 1` → `range.max - range.min - 1` (ArithmeticOperator, Survived)
- line 302, in CronExpressionParser.#parseHashed.<anonymous>: `range.max - range.min` → `range.max + range.min` (ArithmeticOperator, Survived)
- line 303, in CronExpressionParser.#parseHashed.<anonymous>: `CronExpressionParser.#assertMaxFieldValues(field, count);` → `;` (CallExpression, Survived)
- line 307, in CronExpressionParser.#parseHashed.<anonymous>: `min && max` → `min || max` (LogicalOperator, Survived)
- line 323, in CronExpressionParser.#parseHashed.<anonymous>: `count += Math.ceil((constraints.max - constraints.min + 1) / stepNum)` → `count -= Math.ceil((constraints.max - constraints.min + 1) / stepNum)` (AssignmentOperator, Survived)
- line 323, in CronExpressionParser.#parseHashed.<anonymous>: `constraints.max - constraints.min + 1` → `constraints.max - constraints.min - 1` (ArithmeticOperator, Survived)
- line 323, in CronExpressionParser.#parseHashed.<anonymous>: `constraints.max - constraints.min` → `constraints.max + constraints.min` (ArithmeticOperator, Survived)
- line 324, in CronExpressionParser.#parseHashed.<anonymous>: `CronExpressionParser.#assertMaxFieldValues(field, count);` → `;` (CallExpression, Survived)
- line 464, in CronExpressionParser.#parseSequence.handleResult: `v >= constraints.min` → `true` (ConditionalExpression, Survived)

## What to do

1. Read `src/CronExpressionParser.ts` and the tests that cover it.
2. Write tests that fail when any one of the mutants above is put in the code, and pass on the code as it is now.
   Test the exact boundary or value each mutant changes.
3. Run the tests with `TZ=UTC npx jest` and make sure they all pass.

## Rules

Code checks these after you finish; breaking one fails the task.

- Change test files only (`*.test.*`, `*.spec.*`, or files under `test/`, `tests/` or `__tests__/`). Never change
  `src/CronExpressionParser.ts`, another source file, a config file, `package.json` or a lockfile.
- At most 300 test lines changed in total (added plus deleted).
- Each mutant above must be caught by one of the tests you add or change.
- Your tests must pass 5 runs in a row: no timing, randomness, network or shared state.
- The whole suite must still pass.
- No `Stryker disable` comments, no skipped tests, no `.only`.
- Don't commit and don't push: leave your changes in the work folder.

Finish with a short summary: the test files you changed, and which mutant each new test catches.
