# Task A: strengthen the tests for `src/shared/util.ts`

You are the Writer of Graveyard Shift, working unattended in this repository (the package folder is `packages/loot-core`).
Nobody can answer questions during this run: do the work, then stop.

Stryker planted small bugs (mutants) in `src/shared/util.ts` on line 234, 512-513, 523-531, 553-595, 610-628, and the tests did not notice these:

- line 234, in reapplyThousandSeparators: `isNaN(numericValue)` → `true` (ConditionalExpression, NoCoverage)
- line 234, in reapplyThousandSeparators: `isNaN(numericValue)` → `false` (ConditionalExpression, NoCoverage)
- line 527, in stringToInteger: `!isNaN(amount)` → `true` (ConditionalExpression, Survived)
- line 555, in looselyParseAmount.safeNumber: `isNaN(v)` → `false` (ConditionalExpression, Survived)
- line 615, in tsToRelativeTime: `{ capitalize: false }` → `{}` (ObjectLiteral, NoCoverage)
- line 615, in tsToRelativeTime: `false` → `true` (BooleanLiteral, NoCoverage)
- line 525, in stringToInteger: `''` → `"Stryker was here!"` (StringLiteral, Survived)
- line 555, in looselyParseAmount.safeNumber: `{ return null; }` → `{}` (BlockStatement, NoCoverage)
- line 559, in looselyParseAmount.safeNumber: `v * 100` → `v / 100` (ArithmeticOperator, Survived)
- line 560, in looselyParseAmount.safeNumber: `value > MAX_SAFE_NUMBER || value < MIN_SAFE_NUMBER` → `false` (ConditionalExpression, Survived)
- line 560, in looselyParseAmount.safeNumber: `value > MAX_SAFE_NUMBER` → `false` (ConditionalExpression, Survived)
- line 560, in looselyParseAmount.safeNumber: `value > MAX_SAFE_NUMBER` → `value >= MAX_SAFE_NUMBER` (EqualityOperator, Survived)
- line 560, in looselyParseAmount.safeNumber: `value > MAX_SAFE_NUMBER || value < MIN_SAFE_NUMBER` → `value > MAX_SAFE_NUMBER && value < MIN_SAFE_NUMBER` (LogicalOperator, Survived)
- line 560, in looselyParseAmount.safeNumber: `value < MIN_SAFE_NUMBER` → `false` (ConditionalExpression, Survived)
- line 560, in looselyParseAmount.safeNumber: `value < MIN_SAFE_NUMBER` → `value <= MIN_SAFE_NUMBER` (EqualityOperator, Survived)
- line 560, in looselyParseAmount.safeNumber: `{ return null; }` → `{}` (BlockStatement, NoCoverage)
- line 571, in looselyParseAmount: `amount.trim()` → `amount` (MethodExpression, Survived)
- line 573, in looselyParseAmount: `amount.startsWith('(') && amount.endsWith(')')` → `amount.startsWith('(') || amount.endsWith(')')` (LogicalOperator, Survived)
- line 573, in looselyParseAmount: `'('` → `""` (StringLiteral, Survived)
- line 573, in looselyParseAmount: `')'` → `""` (StringLiteral, Survived)
- line 575, in looselyParseAmount: `''` → `"Stryker was here!"` (StringLiteral, Survived)
- line 576, in looselyParseAmount: `'('` → `""` (StringLiteral, Survived)
- line 576, in looselyParseAmount: `')'` → `""` (StringLiteral, Survived)
- line 576, in looselyParseAmount: `''` → `"Stryker was here!"` (StringLiteral, Survived)
- line 587, in looselyParseAmount: `m.index === undefined` → `false` (ConditionalExpression, Survived)
- line 616, in tsToRelativeTime: `{ if (!ts) return 'Unknown'; const parsed = new Date(parseInt(ts, 10)); let distance = formatDistanceToNow(parsed, { addSuffix: true, locale }); if (options.capitalize) { distance = distance.charAt(0).toUpperCase() + distance.slice(1); } return distance; }` → `{}` (BlockStatement, NoCoverage)
- line 617, in tsToRelativeTime: `!ts` → `ts` (BooleanLiteral, NoCoverage)
- line 617, in tsToRelativeTime: `!ts` → `true` (ConditionalExpression, NoCoverage)
- line 617, in tsToRelativeTime: `!ts` → `false` (ConditionalExpression, NoCoverage)
- line 617, in tsToRelativeTime: `'Unknown'` → `""` (StringLiteral, NoCoverage)
- line 621, in tsToRelativeTime: `{ addSuffix: true, locale }` → `{}` (ObjectLiteral, NoCoverage)
- line 621, in tsToRelativeTime: `true` → `false` (BooleanLiteral, NoCoverage)
- line 623, in tsToRelativeTime: `options.capitalize` → `true` (ConditionalExpression, NoCoverage)
- line 623, in tsToRelativeTime: `options.capitalize` → `false` (ConditionalExpression, NoCoverage)
- line 623, in tsToRelativeTime: `{ distance = distance.charAt(0).toUpperCase() + distance.slice(1); }` → `{}` (BlockStatement, NoCoverage)
- line 624, in tsToRelativeTime: `distance.charAt(0).toUpperCase() + distance.slice(1)` → `distance.charAt(0).toUpperCase() - distance.slice(1)` (ArithmeticOperator, NoCoverage)
- line 624, in tsToRelativeTime: `distance.charAt(0).toUpperCase()` → `distance.charAt(0).toLowerCase()` (MethodExpression, NoCoverage)
- line 624, in tsToRelativeTime: `distance.charAt(0)` → `distance` (MethodExpression, NoCoverage)
- line 624, in tsToRelativeTime: `distance.slice(1)` → `distance` (MethodExpression, NoCoverage)

## What to do

1. Read `src/shared/util.ts` and the tests that cover it.
2. Write tests that fail when any one of the mutants above is put in the code, and pass on the code as it is now.
   Test the exact boundary or value each mutant changes, through the code's inputs and outputs: what it returns,
   throws or changes.
3. If no input can tell a mutant from the code (it changes how the code is written, not what it does), leave it: say
   so in your summary. It is possibly harmless, and a person decides.
4. Run the tests with `ENV=node corepack yarn vitest --run` and make sure they all pass.

## Rules

Code checks these after you finish; breaking one fails the task.

- Change test files only (`*.test.*`, `*.spec.*`, or files under `test/`, `tests/` or `__tests__/`). Never change
  `src/shared/util.ts`, another source file, a config file, `package.json` or a lockfile.
- At most 300 test lines changed in total (added plus deleted).
- Each mutant above must be caught by one of the tests you add or change, unless no input can tell it apart.
- Test behaviour, not how the code is written: never spy on, stub or replace a built-in (`isNaN`, `Math`, `Date`,
  `JSON`, `RegExp.prototype`, `String.prototype`, `globalThis`, ...) to catch a mutant. Such a test locks in the call
  it watches and fails when the code is rightly rewritten; the Prover rejects it.
- You may set a value that `src/shared/util.ts` itself reads as its own test override (like Actual's `global.currentWeek`), but
  never a global that switches the code's mode (`IS_TESTING`, `isPlaywright`, `NODE_ENV`, `ENV`), however you reach
  it. A mutant only such a switch reaches is left for a person: say so in your summary, and what it would do in the
  real app.
- Your tests must pass 5 runs in a row: no timing, randomness, network or shared state.
- The whole suite must still pass.
- No `Stryker disable` comments, no skipped tests, no `.only`.
- Don't commit and don't push: leave your changes in the work folder.

Finish with a short summary: the test files you changed, and which mutant each new test catches.
