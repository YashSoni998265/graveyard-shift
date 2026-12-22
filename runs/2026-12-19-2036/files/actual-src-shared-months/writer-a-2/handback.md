# Hand-back 1 of 2: task A on `src/shared/months.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- packages/loot-core/src/shared/months.test.ts, test 'currentWeek returns the real week start outside of testing': it sets `global.IS_TESTING = false` and later restores it with `global.IS_TESTING = wasTesting`. The tests_observe_behaviour check failed on both lines. Delete this test and don't replace that global in any other test.
- The mutants that test targeted are line 147 `→ true`, line 149 block `{}`, line 152 object literal, line 153 format string and the non-testing part of line 146. No test can catch them through inputs and outputs while the testing flag is on. Leave them uncaught so a person can review them as possibly harmless.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
