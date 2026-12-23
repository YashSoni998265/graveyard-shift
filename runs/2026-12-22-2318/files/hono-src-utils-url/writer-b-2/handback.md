# Hand-back 1 of 2: task B on `src/utils/url.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/utils/url.ts:26:23 (extractGroupsFromPath regex): no test fails when the optional `(?:[\d,]+\})?` group becomes required. Add a test that passes extractGroupsFromPath a path with a `{` that isn't followed by digits and `}`, such as `{{}`, and asserts the exact groups returned. Add another test with a quantifier like `{2,3}` inside a group, so both branches are covered.

The rules of task B have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
