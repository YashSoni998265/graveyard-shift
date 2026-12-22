# Hand-back 2 of 2: task B on `src/server/importers/ynab4.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/server/importers/ynab4.ts:473:32 (getBudgetName): no test fails when the regex /(?:^|\/)~*([^/~]+)(?:~[^/]*)?$/ becomes /(?:\/)~*([^/~]+)(?:~[^/]*)?$/. Add a test that passes a path with no '/' (for example a bare budget folder name, with and without a '~' suffix) and asserts the returned budget name. That covers the `^` alternative, which the mutant drops.

The rules of task B have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
