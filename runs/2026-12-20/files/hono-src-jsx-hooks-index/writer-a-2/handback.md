# Hand-back 1 of 2: task A on `src/jsx/hooks/index.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- The full_suite check failed: 3 test files and 12 tests failed, including a logger assertion on `--> GET /plain 200 \d+ms`. The Writer reported a clean run (5717 passed, 0 failed), but the run didn't confirm it. Rerun the whole suite and find out whether the failures come from the new `setState during transitions` block in src/jsx/hooks/dom.test.tsx or were already failing. Fix any that come from …
- The survivors_killed_by_new_tests check was skipped because the suite fails, so the six mutants at lines 115, 219, 228 (two) and 231 (two) are not confirmed as killed. Rerun it once the suite is green.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
