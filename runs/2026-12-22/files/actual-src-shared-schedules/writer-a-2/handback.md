# Hand-back 1 of 2: task A on `src/shared/schedules.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/shared/schedules.ts:127:11 (getScheduleOccurrenceMatchStartDate): the mutants `day > latest → true` and `day > latest → day >= latest` still survive. The Writer says no input can tell them apart. I could not find a test that does, so a person should decide both; do not add a test that depends on how the code is written.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
