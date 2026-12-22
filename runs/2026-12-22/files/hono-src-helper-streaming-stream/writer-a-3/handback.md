# Hand-back 2 of 2: task A on `src/helper/streaming/stream.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/helper/streaming/stream.ts:30:11, 36:14 and 37:9 still survive. They only change what `console.error` prints. No input or output can show that, and a test could only see it by spying on the built-in `console`, which is not allowed. These three mutants should go to a person. No new test is needed.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
