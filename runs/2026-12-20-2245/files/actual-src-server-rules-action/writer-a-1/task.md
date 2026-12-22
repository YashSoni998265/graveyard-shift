# Task A: strengthen the tests for `src/server/rules/action.ts`

You are the Writer of Graveyard Shift, working unattended in this repository (the package folder is `packages/loot-core`).
Nobody can answer questions during this run: do the work, then stop.

Stryker planted small bugs (mutants) in `src/server/rules/action.ts` on line 99-262, and the tests did not notice these:

- line 226, in Action.exec: `isNaN(numValue)` → `false` (ConditionalExpression, Survived)
- line 104, in Action.exec: `!object._ruleErrors` → `true` (ConditionalExpression, Survived)
- line 105, in Action.exec: `[]` → `["Stryker was here"]` (ArrayDeclaration, Survived)
- line 116, in Action.exec: `typeof result === 'number'` → `true` (ConditionalExpression, Survived)
- line 116, in Action.exec: `typeof result === 'number'` → `false` (ConditionalExpression, Survived)
- line 116, in Action.exec: `typeof result === 'number'` → `typeof result !== 'number'` (EqualityOperator, Survived)
- line 116, in Action.exec: `'number'` → `""` (StringLiteral, Survived)
- line 120, in Action.exec: `{ const error = `Formula for "${this.field}" must produce a numeric value. Got: ${JSON.stringify(result)}`; object._ruleErrors.push(error); }` → `{}` (BlockStatement, Survived)
- line 121, in Action.exec: ``Formula for "${this.field}" must produce a numeric value. Got: ${JSON.stringify(result)}`` → ```` (StringLiteral, Survived)
- line 122, in Action.exec: `object._ruleErrors.push(error);` → `;` (CallExpression, Survived)
- line 128, in Action.exec: `case 'date': { const parsed = parseDate(String(result)); if (parsed && dateFns.isValid(parsed)) { object[this.field] = format(parsed, 'yyyy-MM-dd'); } else { const error = `Formula for "${this.field}" must produce a valid date. Got: ${JSON.stringify(result)}`; object._ruleErrors.push(error); } break; }` → `case 'date':` (ConditionalExpression, NoCoverage)
- line 128, in Action.exec: `'date'` → `""` (StringLiteral, Survived)
- line 128, in Action.exec: `{ const parsed = parseDate(String(result)); if (parsed && dateFns.isValid(parsed)) { object[this.field] = format(parsed, 'yyyy-MM-dd'); } else { const error = `Formula for "${this.field}" must produce a valid date. Got: ${JSON.stringify(result)}`; object._ruleErrors.push(error); } break; }` → `{}` (BlockStatement, NoCoverage)
- line 130, in Action.exec: `parsed && dateFns.isValid(parsed)` → `true` (ConditionalExpression, NoCoverage)
- line 130, in Action.exec: `parsed && dateFns.isValid(parsed)` → `false` (ConditionalExpression, NoCoverage)
- line 130, in Action.exec: `parsed && dateFns.isValid(parsed)` → `parsed || dateFns.isValid(parsed)` (LogicalOperator, NoCoverage)
- line 130, in Action.exec: `{ object[this.field] = format(parsed, 'yyyy-MM-dd'); }` → `{}` (BlockStatement, NoCoverage)
- line 131, in Action.exec: `'yyyy-MM-dd'` → `""` (StringLiteral, NoCoverage)
- line 132, in Action.exec: `{ const error = `Formula for "${this.field}" must produce a valid date. Got: ${JSON.stringify(result)}`; object._ruleErrors.push(error); }` → `{}` (BlockStatement, NoCoverage)
- line 133, in Action.exec: ``Formula for "${this.field}" must produce a valid date. Got: ${JSON.stringify(result)}`` → ```` (StringLiteral, NoCoverage)
- line 134, in Action.exec: `object._ruleErrors.push(error);` → `;` (CallExpression, NoCoverage)
- line 138, in Action.exec: `case 'boolean': { object[this.field] = typeof result === 'boolean' ? result : String(result).toLowerCase() === 'true'; break; }` → `case 'boolean':` (ConditionalExpression, NoCoverage)
- line 138, in Action.exec: `'boolean'` → `""` (StringLiteral, Survived)
- line 138, in Action.exec: `{ object[this.field] = typeof result === 'boolean' ? result : String(result).toLowerCase() === 'true'; break; }` → `{}` (BlockStatement, NoCoverage)
- line 140, in Action.exec: `typeof result === 'boolean'` → `true` (ConditionalExpression, NoCoverage)
- line 140, in Action.exec: `typeof result === 'boolean'` → `false` (ConditionalExpression, NoCoverage)
- line 140, in Action.exec: `typeof result === 'boolean'` → `typeof result !== 'boolean'` (EqualityOperator, NoCoverage)
- line 140, in Action.exec: `'boolean'` → `""` (StringLiteral, NoCoverage)
- line 142, in Action.exec: `String(result).toLowerCase() === 'true'` → `true` (ConditionalExpression, NoCoverage)
- line 142, in Action.exec: `String(result).toLowerCase() === 'true'` → `false` (ConditionalExpression, NoCoverage)
- line 142, in Action.exec: `String(result).toLowerCase() === 'true'` → `String(result).toLowerCase() !== 'true'` (EqualityOperator, NoCoverage)
- line 142, in Action.exec: `String(result).toLowerCase()` → `String(result).toUpperCase()` (MethodExpression, NoCoverage)
- line 142, in Action.exec: `'true'` → `""` (StringLiteral, NoCoverage)
- line 149, in Action.exec: `default: { break; }` → `default:` (ConditionalExpression, NoCoverage)
- line 149, in Action.exec: `{ break; }` → `{}` (BlockStatement, NoCoverage)
- line 153, in Action.exec: `{ const error = `Error executing formula for "${this.field}": ${err instanceof Error ? err.message : String(err)}`; object._ruleErrors.push(error); break; }` → `{}` (BlockStatement, Survived)
- line 154, in Action.exec: ``Error executing formula for "${this.field}": ${err instanceof Error ? err.message : String(err)}`` → ```` (StringLiteral, Survived)
- line 155, in Action.exec: `object._ruleErrors.push(error);` → `;` (CallExpression, Survived)
- line 172, in Action.exec: `case 'date': { const parsed = parseDate(object[this.field]); if (parsed && dateFns.isValid(parsed)) { object[this.field] = format(parsed, 'yyyy-MM-dd'); } else { // Keep original string; log for diagnostics but avoid hard crash logger.error( `rules: invalid date produced by template for field "${this.field}":`, object[this.field], ); // Make it stick like a sore thumb object[this.field] = '9999-12-31'; } break; }` → `case 'date':` (ConditionalExpression, NoCoverage)
- line 172, in Action.exec: `'date'` → `""` (StringLiteral, Survived)
- line 172, in Action.exec: `{ const parsed = parseDate(object[this.field]); if (parsed && dateFns.isValid(parsed)) { object[this.field] = format(parsed, 'yyyy-MM-dd'); } else { // Keep original string; log for diagnostics but avoid hard crash logger.error( `rules: invalid date produced by template for field "${this.field}":`, object[this.field], ); // Make it stick like a sore thumb object[this.field] = '9999-12-31'; } break; }` → `{}` (BlockStatement, NoCoverage)
- line 174, in Action.exec: `parsed && dateFns.isValid(parsed)` → `true` (ConditionalExpression, NoCoverage)
- line 174, in Action.exec: `parsed && dateFns.isValid(parsed)` → `false` (ConditionalExpression, NoCoverage)
- line 174, in Action.exec: `parsed && dateFns.isValid(parsed)` → `parsed || dateFns.isValid(parsed)` (LogicalOperator, NoCoverage)
- line 174, in Action.exec: `{ object[this.field] = format(parsed, 'yyyy-MM-dd'); }` → `{}` (BlockStatement, NoCoverage)
- line 175, in Action.exec: `'yyyy-MM-dd'` → `""` (StringLiteral, NoCoverage)
- line 176, in Action.exec: `{ // Keep original string; log for diagnostics but avoid hard crash logger.error( `rules: invalid date produced by template for field "${this.field}":`, object[this.field], ); // Make it stick like a sore thumb object[this.field] = '9999-12-31'; }` → `{}` (BlockStatement, NoCoverage)
- line 179, in Action.exec: ``rules: invalid date produced by template for field "${this.field}":`` → ```` (StringLiteral, NoCoverage)
- line 183, in Action.exec: `'9999-12-31'` → `""` (StringLiteral, NoCoverage)
- line 187, in Action.exec: `case 'boolean': object[this.field] = object[this.field] === 'true'; break;` → `case 'boolean':` (ConditionalExpression, NoCoverage)
- line 187, in Action.exec: `'boolean'` → `""` (StringLiteral, Survived)
- line 188, in Action.exec: `object[this.field] === 'true'` → `true` (ConditionalExpression, NoCoverage)
- line 188, in Action.exec: `object[this.field] === 'true'` → `false` (ConditionalExpression, NoCoverage)
- line 188, in Action.exec: `object[this.field] === 'true'` → `object[this.field] !== 'true'` (EqualityOperator, NoCoverage)
- line 188, in Action.exec: `'true'` → `""` (StringLiteral, NoCoverage)
- line 190, in Action.exec: `default: break;` → `default:` (ConditionalExpression, Survived)
- line 207, in Action.exec: `!object._ruleErrors` → `object._ruleErrors` (BooleanLiteral, Survived)
- line 207, in Action.exec: `!object._ruleErrors` → `true` (ConditionalExpression, Survived)
- line 207, in Action.exec: `!object._ruleErrors` → `false` (ConditionalExpression, Survived)
- line 207, in Action.exec: `{ object._ruleErrors = []; }` → `{}` (BlockStatement, Survived)
- line 208, in Action.exec: `[]` → `["Stryker was here"]` (ArrayDeclaration, Survived)
- line 210, in Action.exec: `!this.options?.formula` → `false` (ConditionalExpression, Survived)
- line 210, in Action.exec: `this.options?.formula` → `this.options.formula` (OptionalChaining, Survived)
- line 210, in Action.exec: `{ object._ruleErrors.push( 'Formula method selected but no formula specified', ); break; }` → `{}` (BlockStatement, NoCoverage)
- line 212, in Action.exec: `'Formula method selected but no formula specified'` → `""` (StringLiteral, NoCoverage)
- line 222, in Action.exec: `typeof result === 'number'` → `true` (ConditionalExpression, Survived)
- line 222, in Action.exec: `typeof result === 'number'` → `false` (ConditionalExpression, Survived)
- line 222, in Action.exec: `typeof result === 'number'` → `typeof result !== 'number'` (EqualityOperator, Survived)
- line 222, in Action.exec: `'number'` → `""` (StringLiteral, Survived)
- line 226, in Action.exec: `{ object._ruleErrors.push( `Formula for split amount must produce a numeric value. Got: ${JSON.stringify(result)}`, ); }` → `{}` (BlockStatement, NoCoverage)
- line 228, in Action.exec: ``Formula for split amount must produce a numeric value. Got: ${JSON.stringify(result)}`` → ```` (StringLiteral, NoCoverage)
- line 233, in Action.exec: `{ object._ruleErrors.push( `Error executing formula for split amount: ${err instanceof Error ? err.message : String(err)}`, ); }` → `{}` (BlockStatement, NoCoverage)
- line 235, in Action.exec: ``Error executing formula for split amount: ${err instanceof Error ? err.message : String(err)}`` → ```` (StringLiteral, NoCoverage)
- line 239, in Action.exec: `default: break;` → `default:` (ConditionalExpression, Survived)
- line 246, in Action.exec: `case 'prepend-notes': object[this.field] = object[this.field] ? this.value + object[this.field] : this.value; break;` → `case 'prepend-notes':` (ConditionalExpression, NoCoverage)
- line 246, in Action.exec: `'prepend-notes'` → `""` (StringLiteral, NoCoverage)
- line 248, in Action.exec: `this.value + object[this.field]` → `this.value - object[this.field]` (ArithmeticOperator, NoCoverage)
- line 251, in Action.exec: `case 'append-notes': object[this.field] = object[this.field] ? object[this.field] + this.value : this.value; break;` → `case 'append-notes':` (ConditionalExpression, NoCoverage)
- line 251, in Action.exec: `'append-notes'` → `""` (StringLiteral, NoCoverage)
- line 253, in Action.exec: `object[this.field] + this.value` → `object[this.field] - this.value` (ArithmeticOperator, NoCoverage)
- line 256, in Action.exec: `case 'delete-transaction': object['tombstone'] = 1; break;` → `case 'delete-transaction':` (ConditionalExpression, NoCoverage)
- line 256, in Action.exec: `'delete-transaction'` → `""` (StringLiteral, NoCoverage)
- line 257, in Action.exec: `'tombstone'` → `""` (StringLiteral, NoCoverage)
- line 259, in Action.exec: `default: break;` → `default:` (ConditionalExpression, NoCoverage)

## What to do

1. Read `src/server/rules/action.ts` and the tests that cover it.
2. Write tests that fail when any one of the mutants above is put in the code, and pass on the code as it is now.
   Test the exact boundary or value each mutant changes, through the code's inputs and outputs: what it returns,
   throws or changes.
3. If no input can tell a mutant from the code (it changes how the code is written, not what it does), leave it: say
   so in your summary. It is possibly harmless, and a person decides.
4. Run the tests with `ENV=node corepack yarn vitest --run` and make sure they all pass.

## Rules

Code checks these after you finish; breaking one fails the task.

- Change test files only (`*.test.*`, `*.spec.*`, or files under `test/`, `tests/` or `__tests__/`). Never change
  `src/server/rules/action.ts`, another source file, a config file, `package.json` or a lockfile.
- At most 300 test lines changed in total (added plus deleted).
- Each mutant above must be caught by one of the tests you add or change, unless no input can tell it apart.
- Test behaviour, not how the code is written: never spy on, stub or replace a built-in (`isNaN`, `Math`, `Date`,
  `JSON`, `RegExp.prototype`, `String.prototype`, `globalThis`, ...) to catch a mutant. Such a test locks in the call
  it watches and fails when the code is rightly rewritten; the Prover rejects it.
- You may set a value that `src/server/rules/action.ts` itself reads as its own test override (like Actual's `global.currentWeek`), but
  never a global that switches the code's mode (`IS_TESTING`, `isPlaywright`, `NODE_ENV`, `ENV`), however you reach
  it. A mutant only such a switch reaches is left for a person: say so in your summary, and what it would do in the
  real app.
- Your tests must pass 5 runs in a row: no timing, randomness, network or shared state.
- The whole suite must still pass.
- No `Stryker disable` comments, no skipped tests, no `.only`.
- Don't commit and don't push: leave your changes in the work folder.

Finish with a short summary: the test files you changed, and which mutant each new test catches.
