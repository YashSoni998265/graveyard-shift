# Hand-back 1 of 2: task A on `src/middleware/logger/index.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- the new tests need a revision: All checks passed, but the new `it.each` test in src/middleware/logger/index.test.ts breaks the built-ins rule. `vi.useFakeTimers({ toFake: ['Date'] })` and `vi.setSystemTime` replace the global `Date` the logger reads. The rule names `Date` as a built-in that tests must never stub or replace. The Writer itself flagged this risk.
- the new tests need a revision: The thousands-separator mutants need an elapsed time of about 1,000,000 ms or more. No request input or response output can produce that without moving the clock. Remove this describe block rather than rework it. Hand the mutants that only a faked clock reaches to a person, with the reason that no test can reach them through inputs and outputs.
- the new tests need a revision: The test is otherwise meaningful and readable. Its cases pin the exact output at the 999 ms, 1000 ms and 1,000s boundaries and at several digit counts. It does not duplicate the existing tests, which only check `/m?s$/` and `/1s/`.
- the new tests need a revision: The Writer's account says it checked the mutants in a separate Node script, and never ran the `'$1'` to empty-string mutant. That is a weak basis, though the survivors check reports all 8 killed.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
