# Hand-back 2 of 2: task A on `src/shared/months.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- months.ts:147 currentWeek, mutant `global.IS_TESTING || Platform.isPlaywright → true`: this survives because IS_TESTING is always true in the suite. No input or output can tell the two apart, so don't write a test for it. Flag it as possibly harmless for a person.
- months.ts:149, 152 and 153 currentWeek, the real-clock branch (block emptied, `{ weekStartsOn: converted }` → `{}`, 'yyyy-MM-dd' → ""): these are NoCoverage because that branch runs only when IS_TESTING and isPlaywright are both false. A test would have to stub or replace a global (IS_TESTING, Platform or Date) to reach it, and that is not allowed. Send these mutants to a person rather than forci…

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
