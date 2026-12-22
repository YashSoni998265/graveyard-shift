# Hand-back 1 of 2: task B on `src/jsx/utils.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/jsx/utils.ts:148:12 (hasUnsafeStyleValue): the mutant that changes `end + 1 - i` to `end + 1 + i` survives, so add a test that calls hasUnsafeStyleValue with inputs where that index arithmetic changes the returned result. Check both a value that must be flagged as unsafe and one that must be accepted. The test must assert the return value only, not which calls the code makes.

The rules of task B have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
