# Hand-back 1 of 2: task A on `src/server/budget/schedule-template.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- The mutant at src/server/budget/schedule-template.ts:416:11 (buildMonthlyOutflow, `date < earliest` → `date <= earliest`) still survives the new tests. The Writer says it is equivalent, so a person needs to approve it. Otherwise, add a test that can tell the two apart through the query's inputs and outputs.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
