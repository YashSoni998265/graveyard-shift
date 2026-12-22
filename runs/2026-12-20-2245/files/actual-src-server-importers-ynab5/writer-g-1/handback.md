# Hand-back 1 of 2: task B on `src/server/importers/ynab5.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- the check "Tests, mutants and SonarQube Cloud" ended failure
- the check "SonarCloud Code Analysis" ended failure: Quality Gate failed
- SonarQube's quality gate: new_reliability_rating is 3 (fails when above 1)
- SonarQube issue AaKUg2ZkyNBwEFzwnYFt (external_stryker:surviving-mutant) on line 506 of packages/loot-core/src/server/importers/ynab5.ts: The tests miss a planted bug: changing `Number.isNaN(latitude) || Number.isNaN(longitude)` to `Number.isNaN(latitude) && Number.isNaN(longitude)` (LogicalOperator) fails no test. Add a test that catches it.

SonarQube's quality gate failed on pull request #3. Read why with your SonarQube tools before editing:

1. Call `get_project_quality_gate_status` with `projectKey: "YashSoni998265_actual"` and `pullRequest: "3"`, and note every condition that failed.
2. Call `search_sonar_issues_in_projects` with `projectKeys: ["YashSoni998265_actual"]`, `pullRequest: "3"` and
   `issueStatuses: ["OPEN"]`, and read the pull request’s issues.
3. Call `show_rule` for the rule of each issue.

Then fix every issue and failed condition you can within the rules of your task, the way each rule describes.

The rules of task B have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
