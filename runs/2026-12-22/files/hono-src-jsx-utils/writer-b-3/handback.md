# Hand-back 2 of 2: task B on `src/jsx/utils.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/jsx/utils.ts:131:10 in hasUnsafeStyleValue: the mutant `i < len` → `i <= len` survives. Add a test that calls hasUnsafeStyleValue with a value that makes the loop's last pass over the final character give a different result than a pass that reads one index past the end. If no input can tell the two apart, hand the mutant to a person instead of forcing a test.

The rules of task B have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
