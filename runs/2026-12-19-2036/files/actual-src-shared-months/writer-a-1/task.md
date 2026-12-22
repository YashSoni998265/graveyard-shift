# Task A: strengthen the tests for `src/shared/months.ts`

You are the Writer of Graveyard Shift, working unattended in this repository (the package folder is `packages/loot-core`).
Nobody can answer questions during this run: do the work, then stop.

Stryker planted small bugs (mutants) in `src/shared/months.ts` on line 13-82, 113-122, 144-156, 270-271, 389, 433-442, and the tests did not notice these:

- line 389, in getMonthIndex: `parseInt(month.slice(5, 7)) - 1` → `parseInt(month.slice(5, 7)) + 1` (ArithmeticOperator, NoCoverage)
- line 389, in getMonthIndex: `month.slice(5, 7)` → `month` (MethodExpression, NoCoverage)
- line 72, in _parse: `month != null` → `true` (ConditionalExpression, Survived)
- line 72, in _parse: `{ return new Date(parseInt(year), parseInt(month) - 1, 1, 12); }` → `{}` (BlockStatement, Survived)
- line 74, in _parse: `{ return new Date(parseInt(year), 0, 1, 12); }` → `{}` (BlockStatement, NoCoverage)
- line 78, in _parse: `{ return new Date(value); }` → `{}` (BlockStatement, NoCoverage)
- line 116, in weekFromDate: `{ const converted = parseInt(firstDayOfWeekIdx || '0') as Day; return d.format( _parse(d.startOfWeek(_parse(date), { weekStartsOn: converted })), 'yyyy-MM-dd', ); }` → `{}` (BlockStatement, NoCoverage)
- line 119, in weekFromDate: `{ weekStartsOn: converted }` → `{}` (ObjectLiteral, NoCoverage)
- line 120, in weekFromDate: `'yyyy-MM-dd'` → `""` (StringLiteral, NoCoverage)
- line 146, in currentWeek: `{ if (global.IS_TESTING || Platform.isPlaywright) { return global.currentWeek || '2017-01-01'; } else { const converted = parseInt(firstDayOfWeekIdx || '0') as Day; return d.format( _parse(d.startOfWeek(new Date(), { weekStartsOn: converted })), 'yyyy-MM-dd', ); } }` → `{}` (BlockStatement, NoCoverage)
- line 147, in currentWeek: `global.IS_TESTING || Platform.isPlaywright` → `true` (ConditionalExpression, NoCoverage)
- line 147, in currentWeek: `global.IS_TESTING || Platform.isPlaywright` → `false` (ConditionalExpression, NoCoverage)
- line 147, in currentWeek: `global.IS_TESTING || Platform.isPlaywright` → `global.IS_TESTING && Platform.isPlaywright` (LogicalOperator, NoCoverage)
- line 147, in currentWeek: `{ return global.currentWeek || '2017-01-01'; }` → `{}` (BlockStatement, NoCoverage)
- line 148, in currentWeek: `global.currentWeek || '2017-01-01'` → `true` (ConditionalExpression, NoCoverage)
- line 148, in currentWeek: `global.currentWeek || '2017-01-01'` → `false` (ConditionalExpression, NoCoverage)
- line 148, in currentWeek: `global.currentWeek || '2017-01-01'` → `global.currentWeek && '2017-01-01'` (LogicalOperator, NoCoverage)
- line 148, in currentWeek: `'2017-01-01'` → `""` (StringLiteral, NoCoverage)
- line 149, in currentWeek: `{ const converted = parseInt(firstDayOfWeekIdx || '0') as Day; return d.format( _parse(d.startOfWeek(new Date(), { weekStartsOn: converted })), 'yyyy-MM-dd', ); }` → `{}` (BlockStatement, NoCoverage)
- line 152, in currentWeek: `{ weekStartsOn: converted }` → `{}` (ObjectLiteral, NoCoverage)
- line 153, in currentWeek: `'yyyy-MM-dd'` → `""` (StringLiteral, NoCoverage)
- line 436, in getWeekEnd: `{ const converted = parseInt(firstDayOfWeekIdx || '0') as Day; return d.format( _parse(d.endOfWeek(_parse(date), { weekStartsOn: converted })), 'yyyy-MM-dd', ); }` → `{}` (BlockStatement, NoCoverage)
- line 439, in getWeekEnd: `{ weekStartsOn: converted }` → `{}` (ObjectLiteral, NoCoverage)
- line 440, in getWeekEnd: `'yyyy-MM-dd'` → `""` (StringLiteral, NoCoverage)

## What to do

1. Read `src/shared/months.ts` and the tests that cover it.
2. Write tests that fail when any one of the mutants above is put in the code, and pass on the code as it is now.
   Test the exact boundary or value each mutant changes, through the code's inputs and outputs: what it returns,
   throws or changes.
3. If no input can tell a mutant from the code (it changes how the code is written, not what it does), leave it: say
   so in your summary. It is possibly harmless, and a person decides.
4. Run the tests with `ENV=node corepack yarn vitest --run` and make sure they all pass.

## Rules

Code checks these after you finish; breaking one fails the task.

- Change test files only (`*.test.*`, `*.spec.*`, or files under `test/`, `tests/` or `__tests__/`). Never change
  `src/shared/months.ts`, another source file, a config file, `package.json` or a lockfile.
- At most 300 test lines changed in total (added plus deleted).
- Each mutant above must be caught by one of the tests you add or change, unless no input can tell it apart.
- Test behaviour, not how the code is written: never spy on, stub or replace a global or a built-in (`isNaN`,
  `Math`, `Date`, `JSON`, `RegExp.prototype`, `String.prototype`, `globalThis`, ...) to catch a mutant. Such a test
  locks in the call it watches and fails when the code is rightly rewritten; the Prover rejects it.
- Your tests must pass 5 runs in a row: no timing, randomness, network or shared state.
- The whole suite must still pass.
- No `Stryker disable` comments, no skipped tests, no `.only`.
- Don't commit and don't push: leave your changes in the work folder.

Finish with a short summary: the test files you changed, and which mutant each new test catches.
