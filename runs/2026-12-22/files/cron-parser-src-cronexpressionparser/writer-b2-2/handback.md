# Hand-back 1 of 2: task B on `src/CronExpressionParser.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/CronExpressionParser.ts:519:21 (#validateRange): no test catches the changed condition `!Number.isNaN(min) && !Number.isNaN(max)`. Add tests that call the parser with a range where min is NaN and another where max is NaN, and assert the result or error for each. They must fail if the condition becomes `true` or if `&&` becomes `||`. Use inputs and outputs only, and don't stub `Number.isNaN`.

The rules of task B have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
