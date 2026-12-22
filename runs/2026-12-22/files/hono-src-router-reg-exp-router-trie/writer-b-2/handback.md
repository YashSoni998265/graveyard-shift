# Hand-back 1 of 2: task B on `src/router/reg-exp-router/trie.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/router/reg-exp-router/trie.ts:29:39 (Trie.insert regex): the check `changed_lines_caught` failed because the mutant that drops the `?` after the inner `(?:[\d,]+\})` group survives. Add a test with a path whose `{...}` regex contains a `{` that is not a `{n,m}` quantifier, for example `/:id{[{a-z]+}` or `/a{b{c}`. Assert the resulting matches or the generated regex. The test must pass with th…

The rules of task B have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
