# Task B: fix the SonarQube issues in `{{file}}`

You are the Writer of Graveyard Shift, working unattended in this repository (the package folder is `{{package_path}}`).
Nobody can answer questions during this run: do the work, then stop.

Mutation testing has proved that the tests catch a mistake on every line these issues point at, so you may change
this code now. The issues:

{{issues}}

## Step 1: read the issues and their rules with your SonarQube tools, before editing

{{sonar_step}}

## Step 2: fix them

- Fix every issue above in `{{file}}`, the way each rule describes a compliant solution.
- Keep the behaviour identical: every input gives the same result and the same errors as before.
- Run the tests of `{{file}}` (`{{test_command}}` followed by their test files) and make sure they all pass.

## Running commands

- Call `task_output`, `task_stop` and `read_tool_output` only through `invoke_deferred_tool`, even where a tool's
  output tells you to call one of them: a direct call ends your run before you answer.
- Run only the tests of the file you work on, in the foreground, with a yield time long enough for them to finish.
  Never leave a command running in the background.
- Never start the whole suite or Stryker: the Prover runs them after you finish.

## Rules

Code checks these after you finish; breaking one fails the task.

- Change `{{file}}` only. Never a test, another source file, a config file, `package.json` or a lockfile.
- At most {{max_lines}} lines changed (added plus deleted).
- Add no untested logic: Stryker runs again on the lines you changed, and every mutant there must be caught by the
  existing tests.
- The whole suite must still pass. One exception: when the only tests your fix fails are tests that watch how the code
  is written rather than what it does (they spy on, stub or replace a global or a built-in, like
  `jest.spyOn(globalThis, 'isNaN')`), keep your fix in place: don't revert it and don't work around the test. Name
  those tests in your summary; the crew has them replaced by tests of behaviour.
- No `Stryker disable` or `NOSONAR` comments. Never mark an issue as accepted or a false positive.
- Don't commit and don't push: leave your changes in the work folder.

Finish with a short summary: each issue key, and how you fixed it.
