# Hand-back 2 of 2: task A on `src/server/transactions/import/parse-file.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- every surviving mutant is killed by a new test: still not caught (Survived): src/server/transactions/import/parse-file.ts:24:17 parseOfxAmount MethodExpression: amount.trim() → amount; still not caught (Survived): src/server/transactions/import/parse-file.ts:26:21 parseOfxAmount MethodExpression: cleaned.slice(1, -1) → cleaned; still not caught (Survived): src/server/transactions/import/parse-file.ts:46:7 parseOfxAmount ConditionalExpression: !cleaned || cleaned === '-' || cleaned === '.' → false; still not caught (Survived): src/server/transactions/import/parse-file.ts:46:7 parseOfxAmount ConditionalExpression: !cleaned || cleaned === '-' → false; still not caught (Survived): src/server/transactions/import/parse-file.ts:46:7 parseOfxAmount LogicalOperator: !cleaned || cleaned === '-' || cleaned === '.' → (!cleaned || cleaned === '-') && cleaned === '.'; still not caught (Survived): src/server/transactions/import/parse-file.ts:46:7 parseOfxAmount LogicalOperator: !cleaned || cleaned === '-' → !cleaned && cleaned === '-'; still not caught (Survived): src/server/transactions/import/parse-file.ts:46:19 parseOfxAmount ConditionalExpression: cleaned === '-' → false; still not caught (Survived): src/server/transactions/import/parse-file.ts:46:31 parseOfxAmount StringLiteral: '-' → ""; still not caught (Survived): src/server/transactions/import/parse-file.ts:46:38 parseOfxAmount ConditionalExpression: cleaned === '.' → false; still not caught (Survived): src/server/transactions/import/parse-file.ts:46:50 parseOfxAmount StringLiteral: '.' → ""; still not caught (Survived): src/server/transactions/import/parse-file.ts:46:55 parseOfxAmount BlockStatement: { return null; } → {}

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
