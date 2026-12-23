# Hand-back 1 of 2: task B on `src/router/trie-router/node.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/router/trie-router/node.ts:180:19 (Node.search): the condition `Object.keys(child.#children).length` can be replaced with `true` and no test fails, so add a test whose input makes this condition decide the result (a route where the child has no children versus one where it has), and assert the matched handlers or params that come out.

The rules of task B have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
