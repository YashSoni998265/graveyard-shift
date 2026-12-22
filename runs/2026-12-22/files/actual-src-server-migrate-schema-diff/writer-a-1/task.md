# Task A: strengthen the tests for `src/server/migrate/schema-diff.ts`

You are the Writer of Graveyard Shift, working unattended in this repository (the package folder is `packages/loot-core`).
Nobody can answer questions during this run: do the work, then stop.

Stryker planted small bugs (mutants) in `src/server/migrate/schema-diff.ts` on line 40, 84, 142-152, and the tests did not notice these:

- line 40, in <module>: `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` → `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` (Regex, Survived)
- line 40, in <module>: `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` → `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` (Regex, Survived)
- line 40, in <module>: `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` → `/'(?:[^']|'')*'|"(?:[^"]|"")"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` (Regex, Survived)
- line 40, in <module>: `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` → `/'(?:[^']|'')*'|"(?:["]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` (Regex, Survived)
- line 40, in <module>: `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` → `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` (Regex, Survived)
- line 40, in <module>: `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` → `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]\]|--[^\n]*|\/\*[\s\S]*?\*\//g` (Regex, Survived)
- line 40, in <module>: `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` → `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[\n]*|\/\*[\s\S]*?\*\//g` (Regex, Survived)
- line 40, in <module>: `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` → `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]\*\//g` (Regex, Survived)
- line 40, in <module>: `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` → `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]|\/\*[\s\S]*?\*\//g` (Regex, Survived)
- line 40, in <module>: `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` → `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\S\S]*?\*\//g` (Regex, Survived)
- line 40, in <module>: `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` → `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\s]*?\*\//g` (Regex, Survived)
- line 40, in <module>: `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g` → `/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[^\s\S]*?\*\//g` (Regex, Survived)
- line 84, in checkClauses: `clauses.sort()` → `clauses` (MethodExpression, Survived)
- line 142, in snapshotSchema.<anonymous>.<anonymous>: `index => sqlite .runQuery<{ name: string }>( db, `PRAGMA index_info("${index.name}")`, [], true, ) .map(column => column.name) .sort() .join(',')` → `() => undefined` (ArrowFunction, Survived)
- line 143, in snapshotSchema.<anonymous>.<anonymous>: `sqlite .runQuery<{ name: string }>( db, `PRAGMA index_info("${index.name}")`, [], true, ) .map(column => column.name) .sort()` → `sqlite.runQuery<{ name: string; }>(db, `PRAGMA index_info("${index.name}")`, [], true).map(column => column.name)` (MethodExpression, Survived)
- line 150, in snapshotSchema.<anonymous>.<anonymous>.<anonymous>: `column => column.name` → `() => undefined` (ArrowFunction, Survived)
- line 152, in snapshotSchema.<anonymous>.<anonymous>: `','` → `""` (StringLiteral, Survived)

## What to do

1. Read `src/server/migrate/schema-diff.ts` and the tests that cover it.
2. Write tests that fail when any one of the mutants above is put in the code, and pass on the code as it is now.
   Test the exact boundary or value each mutant changes, through the code's inputs and outputs: what it returns,
   throws or changes.
3. If no input can tell a mutant from the code (it changes how the code is written, not what it does), leave it: say
   so in your summary. It is possibly harmless, and a person decides.
4. Run the tests with `ENV=node corepack yarn vitest --run` and make sure they all pass.

## Rules

Code checks these after you finish; breaking one fails the task.

- Change test files only (`*.test.*`, `*.spec.*`, or files under `test/`, `tests/` or `__tests__/`). Never change
  `src/server/migrate/schema-diff.ts`, another source file, a config file, `package.json` or a lockfile.
- At most 300 test lines changed in total (added plus deleted).
- Each mutant above must be caught by one of the tests you add or change, unless no input can tell it apart.
- Test behaviour, not how the code is written: never spy on, stub or replace a built-in (`isNaN`, `Math`, `Date`,
  `JSON`, `RegExp.prototype`, `String.prototype`, `globalThis`, ...) to catch a mutant. Such a test locks in the call
  it watches and fails when the code is rightly rewritten; the Prover rejects it.
- You may set a value that `src/server/migrate/schema-diff.ts` itself reads as its own test override (like Actual's `global.currentWeek`), but
  never a global that switches the code's mode (`IS_TESTING`, `isPlaywright`, `NODE_ENV`, `ENV`), however you reach
  it. A mutant only such a switch reaches is left for a person: say so in your summary, and what it would do in the
  real app.
- Your tests must pass 5 runs in a row: no timing, randomness, network or shared state.
- The whole suite must still pass.
- No `Stryker disable` comments, no skipped tests, no `.only`.
- Don't commit and don't push: leave your changes in the work folder.

Finish with a short summary: the test files you changed, and which mutant each new test catches.
