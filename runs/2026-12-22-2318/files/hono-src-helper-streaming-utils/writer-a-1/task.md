# Task A: strengthen the tests for `src/helper/streaming/utils.ts`

You are the Writer of Graveyard Shift, working unattended in this repository (the package folder is `.`).
Nobody can answer questions during this run: do the work, then stop.

Stryker planted small bugs (mutants) in `src/helper/streaming/utils.ts` on line 1-11, and the tests did not notice these:

- line 5, in isOldBunVersion: `false` → `true` (BooleanLiteral, Survived)
- line 7, in isOldBunVersion: `version.startsWith('1.1') || version.startsWith('1.0') || version.startsWith('0.')` → `true` (ConditionalExpression, Survived)
- line 7, in isOldBunVersion: `'1.1'` → `""` (StringLiteral, Survived)
- line 7, in isOldBunVersion: `version.startsWith('1.0')` → `version.endsWith('1.0')` (MethodExpression, NoCoverage)
- line 7, in isOldBunVersion: `'1.0'` → `""` (StringLiteral, NoCoverage)
- line 7, in isOldBunVersion: `version.startsWith('0.')` → `version.endsWith('0.')` (MethodExpression, NoCoverage)
- line 7, in isOldBunVersion: `'0.'` → `""` (StringLiteral, NoCoverage)
- line 9, in isOldBunVersion.isOldBunVersion: `() => result` → `() => undefined` (ArrowFunction, Survived)

## What to do

1. Read `src/helper/streaming/utils.ts` and the tests that cover it.
2. Write tests that fail when any one of the mutants above is put in the code, and pass on the code as it is now.
   Test the exact boundary or value each mutant changes, through the code's inputs and outputs: what it returns,
   throws or changes.
3. If no input can tell a mutant from the code (it changes how the code is written, not what it does), leave it: say
   so in your summary. It is possibly harmless, and a person decides.
4. Run the tests with `env -u NO_COLOR npx vitest run --config vitest.graveyard-shift.config.mts` and make sure they all pass.

## Rules

Code checks these after you finish; breaking one fails the task.

- Change test files only (`*.test.*`, `*.spec.*`, or files under `test/`, `tests/` or `__tests__/`). Never change
  `src/helper/streaming/utils.ts`, another source file, a config file, `package.json` or a lockfile.
- At most 300 test lines changed in total (added plus deleted).
- Each mutant above must be caught by one of the tests you add or change, unless no input can tell it apart.
- Test behaviour, not how the code is written: never spy on, stub or replace a built-in (`isNaN`, `Math`, `Date`,
  `JSON`, `RegExp.prototype`, `String.prototype`, `globalThis`, ...) to catch a mutant. Such a test locks in the call
  it watches and fails when the code is rightly rewritten; the Prover rejects it.
- You may set a value that `src/helper/streaming/utils.ts` itself reads as its own test override (like Actual's `global.currentWeek`), but
  never a global that switches the code's mode (`IS_TESTING`, `isPlaywright`, `NODE_ENV`, `ENV`), however you reach
  it. A mutant only such a switch reaches is left for a person: say so in your summary, and what it would do in the
  real app.
- Your tests must pass 5 runs in a row: no timing, randomness, network or shared state.
- The whole suite must still pass.
- No `Stryker disable` comments, no skipped tests, no `.only`.
- Don't commit and don't push: leave your changes in the work folder.

Finish with a short summary: the test files you changed, and which mutant each new test catches.
