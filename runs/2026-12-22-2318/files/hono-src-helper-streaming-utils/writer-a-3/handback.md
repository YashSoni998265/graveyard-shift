# Hand-back 2 of 2: task A on `src/helper/streaming/utils.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/helper/streaming/utils.ts lines 7 and 9: the seven surviving mutants sit behind a defined `Bun.version`. No input or output on Node can reach them, so don't add `Bun` stubs or globals to kill them; they go to a person.
- src/helper/streaming/utils.test.ts: the second test ('Should keep returning false on subsequent calls…') repeats the first. On Node the function returns at the `typeof Bun` check, so the repeated calls never reach the line 9 self-replacing function. Remove it, or rename it so it doesn't claim to check caching.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
