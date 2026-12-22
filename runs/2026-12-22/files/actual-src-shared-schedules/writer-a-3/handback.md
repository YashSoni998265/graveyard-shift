# Hand-back 2 of 2: task A on `src/shared/schedules.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/shared/schedules.ts:127:11 (getScheduleOccurrenceMatchStartDate): the mutants `day > latest → true` and `day > latest → day >= latest` still survive. The two rows added to `getUpcomingDays` in schedules.test.ts don't reach this line. Either add a test that tells them apart through inputs and outputs, or leave them for a person to decide as equivalent.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
