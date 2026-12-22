# Task B: fix the SonarQube issues in `src/CronExpressionParser.ts`

You are the Writer of Graveyard Shift, working unattended in this repository (the package folder is `.`).
Nobody can answer questions during this run: do the work, then stop.

Mutation testing has proved that the tests catch a mistake on every line these issues point at, so you may change
this code now. The issues:

- `AaKAKGHhi1fEi6AzsH-G` typescript:S7773, line 586: Prefer `Number.NaN` over `NaN`.
- `AaKAKGHhi1fEi6AzsH97` typescript:S7773, line 293: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH98` typescript:S7773, line 294: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH99` typescript:S7773, line 295: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH9-` typescript:S7773, line 308: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH9_` typescript:S7773, line 309: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH-A` typescript:S7773, line 316: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH-E` typescript:S7773, line 536: Prefer `Number.isNaN` over `isNaN`.
- `AaKAKGHhi1fEi6AzsH-H` typescript:S7773, line 612: Prefer `Number.isNaN` over `isNaN`.
- `AaKAKGHhi1fEi6AzsH-B` typescript:S7773, line 463: Prefer `Number.parseInt` over `parseInt`.
- `AaKAKGHhi1fEi6AzsH-C` typescript:S7773, line 519: Prefer `Number.isNaN` over `isNaN`.
- `AaKAKGHhi1fEi6AzsH-D` typescript:S7773, line 519: Prefer `Number.isNaN` over `isNaN`.
- `AaKAKGHhi1fEi6AzsH-F` typescript:S7773, line 580: Prefer `Number.isNaN` over `isNaN`.

## Step 1: read the issues and their rules with your SonarQube tools, before editing

1. Call `search_sonar_issues_in_projects` with `files: ["YashSoni998265_cron-parser:src/CronExpressionParser.ts"]` and `issueStatuses: ["OPEN"]` (the file’s
   component key alone: SonarQube refuses `projectKeys` and `files` together), and read this file’s open issues in
   project `YashSoni998265_cron-parser` (each one’s rule, message and lines).
2. Then call `show_rule` with `key` set to each rule (`typescript:S7773`), and fix each issue the way its rule describes.

## Step 2: fix them

- Fix every issue above in `src/CronExpressionParser.ts`, the way each rule describes a compliant solution.
- Keep the behaviour identical: every input gives the same result and the same errors as before.
- Run the tests with `TZ=UTC npx jest` and make sure they all pass.

## Rules

Code checks these after you finish; breaking one fails the task.

- Change `src/CronExpressionParser.ts` only. Never a test, another source file, a config file, `package.json` or a lockfile.
- At most 120 lines changed (added plus deleted).
- Add no untested logic: Stryker runs again on the lines you changed, and every mutant there must be caught by the
  existing tests.
- The whole suite must still pass.
- No `Stryker disable` or `NOSONAR` comments. Never mark an issue as accepted or a false positive.
- Don't commit and don't push: leave your changes in the work folder.

Finish with a short summary: each issue key, and how you fixed it.
