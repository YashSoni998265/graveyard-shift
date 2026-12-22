# Task A: strengthen the tests for `src/server/transactions/import/parse-file.ts`

You are the Writer of Graveyard Shift, working unattended in this repository (the package folder is `packages/loot-core`).
Nobody can answer questions during this run: do the work, then stop.

Stryker planted small bugs (mutants) in `src/server/transactions/import/parse-file.ts` on line 18-52, and the tests did not notice these:

- line 19, in parseOfxAmount: `!amount || typeof amount !== 'string'` → `false` (ConditionalExpression, Survived)
- line 19, in parseOfxAmount: `!amount || typeof amount !== 'string'` → `!amount && typeof amount !== 'string'` (LogicalOperator, Survived)
- line 19, in parseOfxAmount: `typeof amount !== 'string'` → `false` (ConditionalExpression, Survived)
- line 19, in parseOfxAmount: `{ return null; }` → `{}` (BlockStatement, NoCoverage)
- line 24, in parseOfxAmount: `amount.trim()` → `amount` (MethodExpression, Survived)
- line 25, in parseOfxAmount: `cleaned.startsWith('(') && cleaned.endsWith(')')` → `false` (ConditionalExpression, Survived)
- line 25, in parseOfxAmount: `cleaned.startsWith('(') && cleaned.endsWith(')')` → `cleaned.startsWith('(') || cleaned.endsWith(')')` (LogicalOperator, Survived)
- line 25, in parseOfxAmount: `cleaned.startsWith('(')` → `cleaned.endsWith('(')` (MethodExpression, Survived)
- line 25, in parseOfxAmount: `'('` → `""` (StringLiteral, Survived)
- line 25, in parseOfxAmount: `cleaned.endsWith(')')` → `cleaned.startsWith(')')` (MethodExpression, NoCoverage)
- line 25, in parseOfxAmount: `')'` → `""` (StringLiteral, NoCoverage)
- line 25, in parseOfxAmount: `{ cleaned = '-' + cleaned.slice(1, -1); }` → `{}` (BlockStatement, NoCoverage)
- line 26, in parseOfxAmount: `'-'` → `""` (StringLiteral, NoCoverage)
- line 26, in parseOfxAmount: `cleaned.slice(1, -1)` → `cleaned` (MethodExpression, NoCoverage)
- line 26, in parseOfxAmount: `-1` → `+1` (UnaryOperator, NoCoverage)
- line 30, in parseOfxAmount: `!cleaned.includes('.')` → `true` (ConditionalExpression, Survived)
- line 39, in parseOfxAmount: `decimalIndex !== -1` → `false` (ConditionalExpression, Survived)
- line 39, in parseOfxAmount: `decimalIndex !== -1` → `true` (ConditionalExpression, Survived)
- line 39, in parseOfxAmount: `decimalIndex !== -1` → `decimalIndex === -1` (EqualityOperator, Survived)
- line 39, in parseOfxAmount: `-1` → `+1` (UnaryOperator, Survived)
- line 39, in parseOfxAmount: `{ const beforeDecimal = cleaned.slice(0, decimalIndex); const afterDecimal = cleaned.slice(decimalIndex + 1).replace(/\./g, ''); cleaned = beforeDecimal + '.' + afterDecimal; }` → `{}` (BlockStatement, Survived)
- line 40, in parseOfxAmount: `cleaned.slice(0, decimalIndex)` → `cleaned` (MethodExpression, Survived)
- line 41, in parseOfxAmount: `''` → `"Stryker was here!"` (StringLiteral, Survived)
- line 46, in parseOfxAmount: `!cleaned || cleaned === '-' || cleaned === '.'` → `false` (ConditionalExpression, Survived)
- line 46, in parseOfxAmount: `!cleaned || cleaned === '-'` → `false` (ConditionalExpression, Survived)
- line 46, in parseOfxAmount: `!cleaned || cleaned === '-' || cleaned === '.'` → `(!cleaned || cleaned === '-') && cleaned === '.'` (LogicalOperator, Survived)
- line 46, in parseOfxAmount: `!cleaned || cleaned === '-'` → `!cleaned && cleaned === '-'` (LogicalOperator, Survived)
- line 46, in parseOfxAmount: `cleaned === '-'` → `false` (ConditionalExpression, Survived)
- line 46, in parseOfxAmount: `'-'` → `""` (StringLiteral, Survived)
- line 46, in parseOfxAmount: `cleaned === '.'` → `false` (ConditionalExpression, Survived)
- line 46, in parseOfxAmount: `'.'` → `""` (StringLiteral, Survived)
- line 46, in parseOfxAmount: `{ return null; }` → `{}` (BlockStatement, NoCoverage)

## What to do

1. Read `src/server/transactions/import/parse-file.ts` and the tests that cover it.
2. Write tests that fail when any one of the mutants above is put in the code, and pass on the code as it is now.
   Test the exact boundary or value each mutant changes, through the code's inputs and outputs: what it returns,
   throws or changes.
3. If no input can tell a mutant from the code (it changes how the code is written, not what it does), leave it: say
   so in your summary. It is possibly harmless, and a person decides.
4. Run the tests with `ENV=node corepack yarn vitest --run` and make sure they all pass.

## Rules

Code checks these after you finish; breaking one fails the task.

- Change test files only (`*.test.*`, `*.spec.*`, or files under `test/`, `tests/` or `__tests__/`). Never change
  `src/server/transactions/import/parse-file.ts`, another source file, a config file, `package.json` or a lockfile.
- At most 300 test lines changed in total (added plus deleted).
- Each mutant above must be caught by one of the tests you add or change, unless no input can tell it apart.
- Test behaviour, not how the code is written: never spy on, stub or replace a built-in (`isNaN`, `Math`, `Date`,
  `JSON`, `RegExp.prototype`, `String.prototype`, `globalThis`, ...) to catch a mutant. Such a test locks in the call
  it watches and fails when the code is rightly rewritten; the Prover rejects it.
- You may set a value that `src/server/transactions/import/parse-file.ts` itself reads as its own test override (like Actual's `global.currentWeek`), but
  never a global that switches the code's mode (`IS_TESTING`, `isPlaywright`, `NODE_ENV`, `ENV`), however you reach
  it. A mutant only such a switch reaches is left for a person: say so in your summary, and what it would do in the
  real app.
- Your tests must pass 5 runs in a row: no timing, randomness, network or shared state.
- The whole suite must still pass.
- No `Stryker disable` comments, no skipped tests, no `.only`.
- Don't commit and don't push: leave your changes in the work folder.

Finish with a short summary: the test files you changed, and which mutant each new test catches.
