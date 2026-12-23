# Hand-back 1 of 2: task B on `src/router/reg-exp-router/trie.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/router/reg-exp-router/trie.ts:29:39 (Trie.insert regex): the mutant that makes the optional `(?:[\d,]+\})?` group required survives. Add a test that inserts a path whose `{…}` param contains a nested `{` with no quantifier after it, for example `/:id{a{b}}`, and asserts the resulting route or regex. Add another test with a quantifier such as `{2}` inside the param. Both are reachable through …

The rules of task B have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
