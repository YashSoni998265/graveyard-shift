# Hand-back 2 of 2: task A on `src/middleware/logger/index.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/middleware/logger/index.ts: task A may change test files only, so revert the `export const humanize` change and the JSDoc comment and leave the source file as it was.
- src/middleware/logger/index.test.ts: remove the `humanize` import and the `describe('humanize')` block. They only work with the source export, which is not allowed. Mutants that can't be reached through the logger's inputs and outputs go to a person, not to a test like this.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
