# Hand-back 1 of 2: task A on `src/helper/streaming/utils.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/helper/streaming/utils.test.ts: remove every `vi.stubGlobal('Bun', ...)` call (the no-Bun test, the `it.each` old and new version tests, and the two caching tests), because the tests_observe_behaviour check forbids stubbing the global Bun; test through the inputs and outputs of `isOldBunVersion` instead.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
