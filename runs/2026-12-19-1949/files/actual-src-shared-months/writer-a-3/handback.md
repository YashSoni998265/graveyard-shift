# Hand-back 2 of 2: task A on `src/shared/months.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- The survivors at src/shared/months.ts:147 (ConditionalExpression → true) and 149, 152 and 153 (the emptied block, `{ weekStartsOn }` → `{}`, and `'yyyy-MM-dd'` → `""`) are only reachable by changing `global.IS_TESTING` or `Platform.isPlaywright`. Don't add a test that replaces those globals. These mutants can't be caught through inputs and outputs, so they are possibly harmless and go to a person.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
