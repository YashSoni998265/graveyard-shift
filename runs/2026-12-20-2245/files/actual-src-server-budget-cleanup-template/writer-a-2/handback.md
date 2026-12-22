# Hand-back 1 of 2: task A on `src/server/budget/cleanup-template.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- the new tests need a revision: In cleanup-template.test.ts, the tests 'looks up carryover with the month as YYYYMM for group overspend' and '... for global overspend' assert `expect(db.first).toHaveBeenCalledWith(expect.any(String), [202608, 'cat-o'])` (and `[202608, 'bills']`). That checks which call the code makes and with what arguments, not an input or output. It locks in the exact query parameters, so a fix that looks up …
- the new tests need a revision: The other assertions are fine. The 'covers ... when no carryover is set for that month' tests (amounts 1500 and 1300) and the `toEqual([])` checks all assert behaviour the code must keep. The four tests are not duplicates of each other or of the existing tests. Names are clear, and the helper `mockCarryoverForMonth` is commented and readable.
- the new tests need a revision: The tests mock only the module's `db` dependency. They don't touch built-ins or switch the code's mode, so tests_observe_behaviour is satisfied.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
