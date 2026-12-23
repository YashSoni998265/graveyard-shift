# Task A: replace tests that check how `{{file}}` is written, not what it does

You are the Writer of Graveyard Shift, working unattended in this repository (the package folder is `{{package_path}}`).
Nobody can answer questions during this run: do the work, then stop.

A fix for SonarQube issues in `{{file}}` fails these tests. Graveyard Shift itself added them in an earlier pull request,
and each one observes how the code is written (it spies on, stubs or replaces a global or a built-in) instead of
what the code does:

{{tests}}

Such a test locks in the very call the fix rightly changes. Tests must check behaviour through the code's inputs and
outputs.

## What to do

1. Read `{{file}}` and each test above.
2. For each test, either replace it with a test that checks the same behaviour through inputs and outputs (what the
   code returns, throws or changes), or remove it when no input can show the difference it was watching for.
3. Run the tests you changed (`{{test_command}}` followed by their test files) and make sure they all pass on the code
   as it is now.

The planted bugs (mutants) only these tests caught are possibly harmless: the crew sends them to a person to decide,
so you need not catch them some other way.

## Running commands

- Call `task_output`, `task_stop` and `read_tool_output` only through `invoke_deferred_tool`, even where a tool's
  output tells you to call one of them: a direct call ends your run before you answer.
- Run only the tests of the file you work on, in the foreground, with a yield time long enough for them to finish.
  Never leave a command running in the background.
- Never start the whole suite or Stryker: the Prover runs them after you finish.

## Rules

Code checks these after you finish; breaking one fails the task.

- Change test files only (`*.test.*`, `*.spec.*`, or files under `test/`, `tests/` or `__tests__/`). Never change
  `{{file}}`, another source file, a config file, `package.json` or a lockfile.
- At most {{max_test_lines}} test lines changed in total (added plus deleted).
- Never spy on, stub or replace a global or a built-in (`isNaN`, `Math`, `Date`, `JSON`, `RegExp.prototype`,
  `String.prototype`, `globalThis`, ...): the tests above must be gone or check behaviour.
- Your tests must pass 5 runs in a row: no timing, randomness, network or shared state.
- The whole suite must still pass.
- No `Stryker disable` comments, no skipped tests, no `.only`.
- Don't commit and don't push: leave your changes in the work folder.

Finish with a short summary: each test above, and whether you replaced it (with what) or removed it.
