# Hand-back 2 of 2: task A on `src/server/rules/action.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- diff_guard: packages/loot-core/src/server/rules/action.test.ts changes 309 lines and the limit is 300. Cut at least 9 lines, for example by merging the two 'creates an empty error list' and 'keeps errors already on the object' tests or dropping the coverage-only tests that kill no mutant. The other checks were skipped, so rerun them after the cut.
- action.test.ts, 'uses a sentinel date and logs when the date is invalid' and 'formats a valid date': remove the `logger.error` assertions (`toHaveBeenCalledWith` and `not.toHaveBeenCalled`). They lock in which calls the code makes. Assert only the resulting `object.date` ('9999-12-31' or '2024-03-05').

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
