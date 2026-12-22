# Hand-back 1 of 2: task B on `src/shared/rules.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/shared/rules.ts:200:16: the mutant that changes `item.value && Number.parseFloat(item.value)` to `item.value || Number.parseFloat(item.value)` survives, so no test covers the changed logic. Add a test that unparses an item with an empty or falsy `value` and one with a non-empty numeric `value`. Assert the returned output for each, so the `&&` is distinguished from `||`.

The rules of task B have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
