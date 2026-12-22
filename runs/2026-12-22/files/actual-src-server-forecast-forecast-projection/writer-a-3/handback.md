# Hand-back 2 of 2: task A on `src/server/forecast/forecast-projection.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/server/forecast/forecast-projection.ts:47:5: the `current > latest` → `current >= latest` mutant in maxDate still survives. No test can kill it, because it differs from the original only when the two date strings are equal, and then it returns the same string. Do not add a test for it. Leave it for a person to approve.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
