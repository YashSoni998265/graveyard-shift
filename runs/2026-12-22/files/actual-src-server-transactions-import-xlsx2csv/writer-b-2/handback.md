# Hand-back 1 of 2: task B on `src/server/transactions/import/xlsx2csv.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/server/transactions/import/xlsx2csv.ts:42:28 (isDateFormat): the mutant that replaces `code.slice(0, code.split('').lastIndexOf(']') + 1)` with `code` is not caught by any test. Add a test with a date format code that differs depending on whether the part after the last ']' is cut off, and one with no ']' at all. Assert the resulting isDateFormat output, or the converted CSV, for those inputs.
- The fix added logic that no test covers. Either add a test that fails when this line changes, or keep the original behaviour of this expression.

The rules of task B have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
