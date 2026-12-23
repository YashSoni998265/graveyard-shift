# Task B: fix the SonarQube issues in `src/server/importers/ynab4.ts`

You are the Writer of Graveyard Shift, working unattended in this repository (the package folder is `packages/loot-core`).
Nobody can answer questions during this run: do the work, then stop.

Mutation testing has proved that the tests catch a mistake on every line these issues point at, so you may change
this code now. The issues:

- `AaKAK-QQa4-zqrQvUEDI` typescript:S8786, line 511: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.
- `AaKAK-QQa4-zqrQvUEDH` typescript:S8786, line 473: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.
- `AaKAK-QQa4-zqrQvUEDG` typescript:S7773, line 389: Prefer `Number.parseInt` over `parseInt`.

## Step 1: read the issues and their rules with your SonarQube tools, before editing

1. Call `search_sonar_issues_in_projects` with `files: ["YashSoni998265_actual:packages/loot-core/src/server/importers/ynab4.ts"]` and `issueStatuses: ["OPEN"]` (the file’s
   component key alone: SonarQube refuses `projectKeys` and `files` together), and read this file’s open issues in
   project `YashSoni998265_actual` (each one’s rule, message and lines).
2. Then call `show_rule` with `key` set to each rule (`typescript:S8786`, `typescript:S7773`), and fix each issue the way its rule describes.

## Step 2: fix them

- Fix every issue above in `src/server/importers/ynab4.ts`, the way each rule describes a compliant solution.
- Keep the behaviour identical: every input gives the same result and the same errors as before.
- Run the tests with `ENV=node corepack yarn vitest --run` and make sure they all pass.

## Rules

Code checks these after you finish; breaking one fails the task.

- Change `src/server/importers/ynab4.ts` only. Never a test, another source file, a config file, `package.json` or a lockfile.
- At most 120 lines changed (added plus deleted).
- Add no untested logic: Stryker runs again on the lines you changed, and every mutant there must be caught by the
  existing tests.
- The whole suite must still pass. One exception: when the only tests your fix fails are tests that watch how the code
  is written rather than what it does (they spy on, stub or replace a global or a built-in, like
  `jest.spyOn(globalThis, 'isNaN')`), keep your fix in place: don't revert it and don't work around the test. Name
  those tests in your summary; the crew has them replaced by tests of behaviour.
- No `Stryker disable` or `NOSONAR` comments. Never mark an issue as accepted or a false positive.
- Don't commit and don't push: leave your changes in the work folder.

Finish with a short summary: each issue key, and how you fixed it.
