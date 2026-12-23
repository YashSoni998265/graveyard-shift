# Hand-back 1 of 2: task B on `src/server/importers/ynab4.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/server/importers/ynab4.ts:473:32 (getBudgetName): no test fails when the end anchor `$` is dropped from the regex. Add a test that passes a multi-segment path, such as one with a parent folder, and asserts the exact budget name returned. The test should also cover a name with a `~` suffix.

The rules of task B have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
