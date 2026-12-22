# Hand-back 1 of 2: task A on `src/shared/months.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- packages/loot-core/src/shared/months.test.ts, test 'currentWeek returns the fixed test week unless one is configured': remove the part that assigns `global.currentWeek` and restores it. Keep only the default-value assertions, `currentWeek()` and `currentWeek('3')` both returning '2017-01-01'.
- packages/loot-core/src/shared/months.test.ts, test 'currentWeek returns the start of the real current week outside tests': delete it. It sets `global.IS_TESTING = false` and `global.currentWeek = '2020-02-02'`, which replaces globals, and no input or output can reach that branch without doing so. Leave the mutants on the `currentWeek` branches that need those globals (lines 147-153) unkilled so a…

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
