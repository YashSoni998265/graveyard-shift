# Tonight's plan

- **github.com/YashSoni998265/cron-parser** (SonarQube `YashSoni998265_cron-parser`, targets/cron-parser.yml): 0 open issues, 0 files tonight, 0 issues left out
- **github.com/YashSoni998265/actual** (SonarQube `YashSoni998265_actual`, targets/actual.yml): 101 open issues, 16 files tonight, 74 issues left out
- **github.com/YashSoni998265/hono** (SonarQube `YashSoni998265_hono`, targets/hono.yml): 25 open issues, 12 files tonight, 11 issues left out

| # | File | Issues | Coverage | Cognitive complexity | Risk | Why |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | YashSoni998265/actual: packages/loot-core/src/server/importers/ynab4.ts | 3 (typescript:S8786 ×2, typescript:S7773 ×1) | 59.3% | 88 | 35.82 | Three regex and parsing issues in a 59%-covered file with very high complexity (88); the regexes can backtrack super-linearly on large inputs, so review the parsing carefully. |
| 2 | YashSoni998265/hono: src/router/reg-exp-router/trie.ts | 1 (typescript:S8786 ×1) | 95% | 15 | 0.75 | Trie matcher has one super-linear regex at line 29 that can slow routing; the file is 95% covered, so the change is well guarded. |
| 3 | YashSoni998265/actual: packages/loot-core/src/server/preferences/app.ts | 1 (typescript:S3516 ×1) | 28.1% | 34 | 24.45 | A blocker-level issue where a function always returns the same value, in a file with only 28% test coverage and complexity 34, so the logic deserves a careful look. |
| 4 | YashSoni998265/hono: src/router/trie-router/node.ts | 1 (typescript:S1751 ×1) | 99.5% | 143 | 0.72 | Node router has a single-iteration loop at line 180 that is likely a logic bug; cognitive complexity is very high at 143, and coverage is 99.5%. |
| 5 | YashSoni998265/actual: packages/loot-core/src/server/rules/condition.ts | 1 (typescript:S3516 ×1) | 79.4% | 98 | 20.19 | A blocker where a function always returns the same value, in a file with complexity 98; coverage is 79%, so the fix is mostly covered by existing tests. |
| 6 | YashSoni998265/hono: src/helper/css/index.ts | 1 (typescript:S9383 ×1) | 98.1% | 28 | 0.53 | Unawaited or unhandled promise at line 163 could silently swallow rejections; the file is 98.1% covered with moderate complexity of 28. |
| 7 | YashSoni998265/actual: packages/loot-core/src/server/transactions/import/qif2json.ts | 1 (typescript:S7773 ×1) | 65.9% | 17 | 5.8 | Uses global parseFloat instead of Number.parseFloat, a low-risk style fix in a file with 66% coverage and modest complexity (17). |
| 8 | YashSoni998265/hono: src/utils/url.ts | 2 (typescript:S7773 ×1, typescript:S8786 ×1) | 99.6% | 122 | 0.49 | URL utilities have a backtracking regex at line 26 and a global isNaN call at line 220; cognitive complexity is 122 and coverage is 99.6%. |
| 9 | YashSoni998265/actual: packages/loot-core/src/server/budget/base.ts | 2 (typescript:S7773 ×2) | 93.4% | 81 | 5.35 | Two uses of global parseInt where Number.parseInt is preferred, a low-risk fix in a file with 93% coverage but high complexity (81). |
| 10 | YashSoni998265/hono: src/helper/streaming/utils.ts | 1 (typescript:S6861 ×1) | 85.7% | 2 | 0.29 | A mutable exported let at line 1 can be reassigned by importers and cause surprising behaviour; the file has low complexity and 85.7% coverage. |
| 11 | YashSoni998265/actual: packages/loot-core/src/server/migrate/migrations.ts | 1 (typescript:S7773 ×1) | 78.6% | 21 | 4.49 | Uses global parseInt where Number.parseInt is preferred; a low-risk change in a file with 79% coverage and complexity 21. |
| 12 | YashSoni998265/hono: src/utils/html.ts | 1 (typescript:S7727 ×1) | 99.2% | 32 | 0.26 | Passing a function directly to filter at line 180 is a high-reliability risk; the file is 99.2% covered with complexity 32. |
| 13 | YashSoni998265/actual: packages/loot-core/src/server/migrate/schema-diff.ts | 3 (typescript:S8786 ×1, typescript:S2871 ×2) | 98.2% | 61 | 1.1 | Sorting without a locale-aware compare function can produce unreliable alphabetical order, and a regex can backtrack; the file is 98% covered, so changes are well tested. |
| 14 | YashSoni998265/hono: src/jsx/dom/components.ts | 1 (typescript:S9383 ×1) | 91.7% | 2 | 0.17 | An unhandled promise at line 34 could hide rejections in the JSX DOM components; the file is 91.7% covered with low complexity. |
| 15 | YashSoni998265/actual: packages/loot-core/src/server/transactions/import/ofx2json.ts | 2 (typescript:S8786 ×2) | 95.2% | 14 | 0.67 | Two regexes can backtrack super-linearly on long OFX input; the file has 95% coverage and modest complexity (14), so changes are well tested. |
| 16 | YashSoni998265/hono: src/utils/cookie.ts | 1 (typescript:S7767 ×1) | 100% | 67 | 0 | Using bitwise OR for truncation at line 224 can misbehave on large numbers; the file is fully covered, but its complexity is 67. |
| 17 | YashSoni998265/actual: packages/loot-core/src/server/tests/mockSyncServer.ts | 1 (typescript:S7773 ×1) | 81.1% | 3 | 0.57 | Uses global parseFloat instead of Number.parseFloat in a test mock; a low-risk style fix with 81% coverage and minimal complexity. |
| 18 | YashSoni998265/hono: src/hono-base.ts | 1 (typescript:S2201 ×1) | 100% | 40 | 0 | A map call whose result is discarded at line 228 should be forEach; the file is fully covered with complexity 40. |
| 19 | YashSoni998265/actual: packages/loot-core/src/server/rules/handlebars-helpers.ts | 1 (typescript:S7727 ×1) | 98.3% | 33 | 0.56 | Passes a function directly to reduce, which can break when reduce supplies extra arguments; the file is 98% covered, so the change is well tested. |
| 20 | YashSoni998265/hono: src/middleware/logger/index.ts | 2 (typescript:S7767 ×1, typescript:S8786 ×1) | 100% | 4 | 0 | Bitwise OR truncation at line 30 and a backtracking regex at line 18 both need fixing; the file is fully covered with low complexity of 4. |
| 21 | YashSoni998265/actual: packages/loot-core/src/server/accounts/title/index.ts | 1 (typescript:S7737 ×1) | 90.7% | 6 | 0.56 | An object literal used as a default parameter can be fragile for callers; a medium-risk fix in a file with 91% coverage and low complexity (6). |
| 22 | YashSoni998265/hono: src/jsx/dom/hooks/index.ts | 1 (typescript:S9383 ×1) | 100% | 3 | 0 | An unhandled promise at line 63 could hide errors in JSX DOM hooks; the file is fully covered with low complexity of 3. |
| 23 | YashSoni998265/actual: packages/loot-core/src/server/sync/serialization.ts | 1 (typescript:S7773 ×1) | 94.7% | 9 | 0.48 | Uses global parseFloat instead of Number.parseFloat, a low-risk fix in a file with 95% coverage and low complexity (9). |
| 24 | YashSoni998265/hono: src/utils/headers.ts | 1 (typescript:S4335 ×1) | — | 0 | 0 | A type intersection at line 355 is flagged as an empty or unnecessary type; coverage is unknown and complexity is 0, so the risk is limited to type correctness. |
| 25 | YashSoni998265/actual: packages/loot-core/src/shared/tags.ts | 1 (typescript:S8786 ×1) | 95% | 9 | 0.45 | A regex can backtrack super-linearly on certain inputs; the file has 95% coverage and low complexity (9), so the change is well tested. |
| 26 | YashSoni998265/actual: packages/loot-core/src/shared/async.ts | 1 (typescript:S6544 ×1) | 100% | 5 | 0 | A Promise is used where a boolean is expected, which can silently misbehave; the file has full 100% coverage and low complexity (5). |
| 27 | YashSoni998265/actual: packages/loot-core/src/platform/server/asyncStorage/index.ts | 6 (typescript:S6671 ×6) | 0% | 0 | 0 | Six promise rejections don't use Error objects, which hinders debugging; the file has no test coverage, so changes here are unverified by tests. |
| 28 | YashSoni998265/actual: packages/loot-core/src/types/handlers.ts | 1 (typescript:S4335 ×1) | — | 0 | 0 | An intersection with a type that has no members may be unintended and needs review; coverage is unknown, and the file is type-only with zero complexity. |

## Waiting for review (11 pull requests from earlier runs; watch mode checks them every 15 min)

- #15 YashSoni998265/actual: src/server/spreadsheet/globals.ts (graveyard/actual-src-server-spreadsheet-globals)
- #14 YashSoni998265/actual: src/server/transactions/import/xlsx2csv.ts (graveyard/actual-src-server-transactions-import-xlsx2csv)
- #8 YashSoni998265/actual: src/server/models.ts (graveyard/actual-src-server-models)
- #7 YashSoni998265/actual: src/server/schedules/app.ts (graveyard/actual-src-server-schedules-app)
- #6 YashSoni998265/actual: src/server/budget/cleanup-template.ts (graveyard/actual-src-server-budget-cleanup-template)
- #5 YashSoni998265/actual: src/server/budget/actions.ts (graveyard/actual-src-server-budget-actions)
- #4 YashSoni998265/actual: src/server/aql/compiler.ts (graveyard/actual-src-server-aql-compiler)
- #3 YashSoni998265/actual: src/server/importers/ynab5.ts (graveyard/actual-src-server-importers-ynab5)
- #11 YashSoni998265/hono: src/jsx/children.ts (graveyard/hono-src-jsx-children)
- #4 YashSoni998265/hono: src/jsx/base.ts (graveyard/hono-src-jsx-base)
- #3 YashSoni998265/hono: src/middleware/body-limit/index.ts (graveyard/hono-src-middleware-body-limit-index)

## Left out from earlier runs' records

The files take turns between the repos, each repo's files in its own ranking.

No test reaches these files, so their file jobs would give up at once (a person adds a test first): 6 files.

- YashSoni998265/actual: src/platform/server/sqlite/storage/opfs-sahpool.ts: 4 issues; run 2026-12-22: the survey: no tests reach it with this target's test command (corepack yarn vitest --run): Stryker's test run found no test that imports it
- YashSoni998265/actual: src/platform/server/fs/fs.legacy.ts: 1 issue; run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”
- YashSoni998265/actual: src/platform/server/sqlite/storage/idb-memory.ts: 2 issues; run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”
- YashSoni998265/actual: src/platform/server/sqlite/wasm.ts: 1 issue; run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”
- YashSoni998265/actual: src/platform/client/connection/index.electron.ts: 2 issues; run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”
- YashSoni998265/actual: src/platform/server/indexeddb/index.ts: 3 issues; run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”

No mutant reaches these issues' lines, so there is nothing to prove there: 5 issues.

- AaKAK-Q8a4-zqrQvUEDj in YashSoni998265/actual: src/platform/client/connection/index.ts lines 205-210; run 2026-12-20-2245: no mutants even in the enclosing function
- AaKAK-Q8a4-zqrQvUEDk in YashSoni998265/actual: src/platform/client/connection/index.ts lines 205-210; run 2026-12-20-2245: no mutants even in the enclosing function
- AaKAK-RLa4-zqrQvUED1 in YashSoni998265/actual: src/shared/test-helpers.ts line 3; run 2026-12-20-2245: no mutants, outside every function
- AaKAK-Qia4-zqrQvUEDP in YashSoni998265/actual: src/server/main.ts line 53; run 2026-12-20-2245: no mutants, outside every function
- AaKTD5HKJ7EgO8WEZdLy in YashSoni998265/hono: src/client/client.ts lines 155-249; run 2026-12-22: no mutants even in the enclosing function

## Left out (85 issues)

- AaKAK-Pxa4-zqrQvUEC9 in YashSoni998265/actual: packages/loot-core/src/server/migrate/cli.ts: has a SECURITY impact: a person handles it
- AaKAK-O3a4-zqrQvUEC1 in YashSoni998265/actual: packages/loot-core/src/server/transactions/import/xlsx2csv.ts: waiting for review in #14 (the crew's own pull request from an earlier run)
- AaKAK-OBa4-zqrQvUECt in YashSoni998265/actual: packages/loot-core/src/server/budget/actions.ts: waiting for review in #5 (the crew's own pull request from an earlier run)
- AaKAK-Qda4-zqrQvUEDN in YashSoni998265/actual: packages/loot-core/src/server/update.ts: has a SECURITY impact: a person handles it
- AaKAK-POa4-zqrQvUEC2 in YashSoni998265/actual: packages/loot-core/src/server/schedules/app.ts: waiting for review in #7 (the crew's own pull request from an earlier run)
- AaKAK-POa4-zqrQvUEC3 in YashSoni998265/actual: packages/loot-core/src/server/schedules/app.ts: waiting for review in #7 (the crew's own pull request from an earlier run)
- AaKAK-P4a4-zqrQvUEDC in YashSoni998265/actual: packages/loot-core/src/server/importers/ynab5.ts: waiting for review in #3 (the crew's own pull request from an earlier run)
- AaKAK-P4a4-zqrQvUEDD in YashSoni998265/actual: packages/loot-core/src/server/importers/ynab5.ts: waiting for review in #3 (the crew's own pull request from an earlier run)
- AaKAK-P4a4-zqrQvUEDE in YashSoni998265/actual: packages/loot-core/src/server/importers/ynab5.ts: waiting for review in #3 (the crew's own pull request from an earlier run)
- AaKAK-P4a4-zqrQvUEDF in YashSoni998265/actual: packages/loot-core/src/server/importers/ynab5.ts: waiting for review in #3 (the crew's own pull request from an earlier run)
- AaKAK-Pxa4-zqrQvUEC- in YashSoni998265/actual: packages/loot-core/src/server/migrate/cli.ts: has a SECURITY impact: a person handles it
- AaKAK-Mua4-zqrQvUECe in YashSoni998265/actual: packages/loot-core/src/server/rules/action.ts: has a SECURITY impact: a person handles it
- AaKAK-NPa4-zqrQvUECo in YashSoni998265/actual: packages/loot-core/src/server/budget/cleanup-template.ts: waiting for review in #6 (the crew's own pull request from an earlier run)
- AaKAK-NPa4-zqrQvUECp in YashSoni998265/actual: packages/loot-core/src/server/budget/cleanup-template.ts: waiting for review in #6 (the crew's own pull request from an earlier run)
- AaKAK-Q3a4-zqrQvUEDf in YashSoni998265/actual: packages/loot-core/src/platform/server/connection/index.ts: has a SECURITY impact: a person handles it
- AaKAK-MYa4-zqrQvUECc in YashSoni998265/actual: packages/loot-core/src/server/aql/compiler.ts: waiting for review in #4 (the crew's own pull request from an earlier run)
- AaKAK-OBa4-zqrQvUECs in YashSoni998265/actual: packages/loot-core/src/server/budget/actions.ts: waiting for review in #5 (the crew's own pull request from an earlier run)
- AaKAK-Qga4-zqrQvUEDO in YashSoni998265/actual: packages/loot-core/src/server/models.ts: waiting for review in #8 (the crew's own pull request from an earlier run)
- AaKAK-PQa4-zqrQvUEC4 in YashSoni998265/actual: packages/loot-core/src/server/spreadsheet/globals.ts: waiting for review in #15 (the crew's own pull request from an earlier run)
- AaKAK-PQa4-zqrQvUEC5 in YashSoni998265/actual: packages/loot-core/src/server/spreadsheet/globals.ts: waiting for review in #15 (the crew's own pull request from an earlier run)
- AaKAK-RSa4-zqrQvUED6 in YashSoni998265/actual: packages/loot-core/src/shared/schedules.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-RSa4-zqrQvUED7 in YashSoni998265/actual: packages/loot-core/src/shared/schedules.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-RSa4-zqrQvUED8 in YashSoni998265/actual: packages/loot-core/src/shared/schedules.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-RSa4-zqrQvUED9 in YashSoni998265/actual: packages/loot-core/src/shared/schedules.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-RSa4-zqrQvUED- in YashSoni998265/actual: packages/loot-core/src/shared/schedules.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-RSa4-zqrQvUED_ in YashSoni998265/actual: packages/loot-core/src/shared/schedules.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-RSa4-zqrQvUEEA in YashSoni998265/actual: packages/loot-core/src/shared/schedules.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-RSa4-zqrQvUEEB in YashSoni998265/actual: packages/loot-core/src/shared/schedules.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-M6a4-zqrQvUECn in YashSoni998265/actual: packages/loot-core/src/server/budget/schedule-template.ts: waiting for you: approve 1 mutant (npm run approve)
- AaKAK-ROa4-zqrQvUED2 in YashSoni998265/actual: packages/loot-core/src/shared/formulas/customFunctions.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-ROa4-zqrQvUED3 in YashSoni998265/actual: packages/loot-core/src/shared/formulas/customFunctions.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-ROa4-zqrQvUED4 in YashSoni998265/actual: packages/loot-core/src/shared/formulas/customFunctions.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-ROa4-zqrQvUED5 in YashSoni998265/actual: packages/loot-core/src/shared/formulas/customFunctions.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-PZa4-zqrQvUEC7 in YashSoni998265/actual: packages/loot-core/src/server/forecast/forecast-projection.ts: waiting for you: approve 1 mutant (npm run approve)
- AaKAK-Mua4-zqrQvUECj in YashSoni998265/actual: packages/loot-core/src/server/rules/action.ts: waiting for you: approve 13 mutants (npm run approve)
- AaKAK-Mua4-zqrQvUECk in YashSoni998265/actual: packages/loot-core/src/server/rules/action.ts: waiting for you: approve 13 mutants (npm run approve)
- AaKAK-Mua4-zqrQvUECf in YashSoni998265/actual: packages/loot-core/src/server/rules/action.ts: waiting for you: approve 13 mutants (npm run approve)
- AaKAK-Mua4-zqrQvUECg in YashSoni998265/actual: packages/loot-core/src/server/rules/action.ts: waiting for you: approve 13 mutants (npm run approve)
- AaKAK-Mua4-zqrQvUECh in YashSoni998265/actual: packages/loot-core/src/server/rules/action.ts: waiting for you: approve 13 mutants (npm run approve)
- AaKAK-Mua4-zqrQvUECi in YashSoni998265/actual: packages/loot-core/src/server/rules/action.ts: waiting for you: approve 13 mutants (npm run approve)
- AaKAK-QWa4-zqrQvUEDK in YashSoni998265/actual: packages/loot-core/src/server/db/index.ts: waiting for you: approve 1 mutant (npm run approve)
- AaKAK-QWa4-zqrQvUEDJ in YashSoni998265/actual: packages/loot-core/src/server/db/index.ts: waiting for you: approve 1 mutant (npm run approve)
- AaKAK-R8a4-zqrQvUEEG in YashSoni998265/actual: packages/loot-core/src/shared/util.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKAK-R8a4-zqrQvUEED in YashSoni998265/actual: packages/loot-core/src/shared/util.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKAK-R8a4-zqrQvUEEL in YashSoni998265/actual: packages/loot-core/src/shared/util.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKAK-R8a4-zqrQvUEEM in YashSoni998265/actual: packages/loot-core/src/shared/util.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKAK-R8a4-zqrQvUEEE in YashSoni998265/actual: packages/loot-core/src/shared/util.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKAK-R8a4-zqrQvUEEI in YashSoni998265/actual: packages/loot-core/src/shared/util.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKAK-R8a4-zqrQvUEEJ in YashSoni998265/actual: packages/loot-core/src/shared/util.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKAK-R8a4-zqrQvUEEK in YashSoni998265/actual: packages/loot-core/src/shared/util.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKAK-R8a4-zqrQvUEEF in YashSoni998265/actual: packages/loot-core/src/shared/util.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKAK-R8a4-zqrQvUEEH in YashSoni998265/actual: packages/loot-core/src/shared/util.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKAK-OZa4-zqrQvUECw in YashSoni998265/actual: packages/loot-core/src/server/transactions/import/parse-file.ts: waiting for you: approve 11 mutants (npm run approve)
- AaKAK-OZa4-zqrQvUECx in YashSoni998265/actual: packages/loot-core/src/server/transactions/import/parse-file.ts: waiting for you: approve 11 mutants (npm run approve)
- AaKAK-Oca4-zqrQvUECz in YashSoni998265/actual: packages/loot-core/src/server/transactions/import/xmlcamt2json.ts: waiting for you: approve 1 mutant (npm run approve)
- AaKAK-Oca4-zqrQvUEC0 in YashSoni998265/actual: packages/loot-core/src/server/transactions/import/xmlcamt2json.ts: waiting for you: approve 1 mutant (npm run approve)
- AaKAK-RFa4-zqrQvUEDo in YashSoni998265/actual: packages/loot-core/src/shared/transactions.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-Qxa4-zqrQvUEDW in YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/storage/opfs-sahpool.ts: no test reaches it (run 2026-12-22: the survey: no tests reach it with this target's test command (corepack yarn vitest --run): Stryker's test run found no test that imports it): its file job would give up at once; a person adds a test first
- AaKAK-Qxa4-zqrQvUEDV in YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/storage/opfs-sahpool.ts: no test reaches it (run 2026-12-22: the survey: no tests reach it with this target's test command (corepack yarn vitest --run): Stryker's test run found no test that imports it): its file job would give up at once; a person adds a test first
- AaKAK-Qxa4-zqrQvUEDX in YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/storage/opfs-sahpool.ts: no test reaches it (run 2026-12-22: the survey: no tests reach it with this target's test command (corepack yarn vitest --run): Stryker's test run found no test that imports it): its file job would give up at once; a person adds a test first
- AaKAK-Qxa4-zqrQvUEDY in YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/storage/opfs-sahpool.ts: no test reaches it (run 2026-12-22: the survey: no tests reach it with this target's test command (corepack yarn vitest --run): Stryker's test run found no test that imports it): its file job would give up at once; a person adds a test first
- AaKAK-Qoa4-zqrQvUEDR in YashSoni998265/actual: packages/loot-core/src/platform/server/fs/fs.legacy.ts: no test reaches it (run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”): its file job would give up at once; a person adds a test first
- AaKAK-Qta4-zqrQvUEDT in YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/storage/idb-memory.ts: no test reaches it (run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”): its file job would give up at once; a person adds a test first
- AaKAK-Qta4-zqrQvUEDU in YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/storage/idb-memory.ts: no test reaches it (run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”): its file job would give up at once; a person adds a test first
- AaKAK-Qqa4-zqrQvUEDS in YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/wasm.ts: no test reaches it (run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”): its file job would give up at once; a person adds a test first
- AaKAK-Q9a4-zqrQvUEDl in YashSoni998265/actual: packages/loot-core/src/platform/client/connection/index.electron.ts: no test reaches it (run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”): its file job would give up at once; a person adds a test first
- AaKAK-Q9a4-zqrQvUEDm in YashSoni998265/actual: packages/loot-core/src/platform/client/connection/index.electron.ts: no test reaches it (run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”): its file job would give up at once; a person adds a test first
- AaKAK-Q8a4-zqrQvUEDj in YashSoni998265/actual: packages/loot-core/src/platform/client/connection/index.ts: no mutant reaches line 205 (run 2026-12-20-2245: no mutants even in the enclosing function): there is nothing to prove there
- AaKAK-Q8a4-zqrQvUEDk in YashSoni998265/actual: packages/loot-core/src/platform/client/connection/index.ts: no mutant reaches line 208 (run 2026-12-20-2245: no mutants even in the enclosing function): there is nothing to prove there
- AaKAK-Q6a4-zqrQvUEDg in YashSoni998265/actual: packages/loot-core/src/platform/server/indexeddb/index.ts: no test reaches it (run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”): its file job would give up at once; a person adds a test first
- AaKAK-Q6a4-zqrQvUEDh in YashSoni998265/actual: packages/loot-core/src/platform/server/indexeddb/index.ts: no test reaches it (run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”): its file job would give up at once; a person adds a test first
- AaKAK-Q6a4-zqrQvUEDi in YashSoni998265/actual: packages/loot-core/src/platform/server/indexeddb/index.ts: no test reaches it (run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”): its file job would give up at once; a person adds a test first
- AaKAK-RLa4-zqrQvUED1 in YashSoni998265/actual: packages/loot-core/src/shared/test-helpers.ts: no mutant reaches line 3 (run 2026-12-20-2245: no mutants, outside every function): there is nothing to prove there
- AaKAK-Qia4-zqrQvUEDP in YashSoni998265/actual: packages/loot-core/src/server/main.ts: no mutant reaches line 53 (run 2026-12-20-2245: no mutants, outside every function): there is nothing to prove there
- AaKTD5FOJ7EgO8WEZdLm in YashSoni998265/hono: src/middleware/body-limit/index.ts: waiting for review in #3 (the crew's own pull request from an earlier run)
- AaKTD5C6J7EgO8WEZdLc in YashSoni998265/hono: src/jsx/children.ts: waiting for review in #11 (the crew's own pull request from an earlier run)
- AaKTD5C6J7EgO8WEZdLd in YashSoni998265/hono: src/jsx/children.ts: waiting for review in #11 (the crew's own pull request from an earlier run)
- AaKTD5FOJ7EgO8WEZdLl in YashSoni998265/hono: src/middleware/body-limit/index.ts: waiting for review in #3 (the crew's own pull request from an earlier run)
- AaKTD5C5J7EgO8WEZdLa in YashSoni998265/hono: src/jsx/base.ts: waiting for review in #4 (the crew's own pull request from an earlier run)
- AaKTD5C5J7EgO8WEZdLb in YashSoni998265/hono: src/jsx/base.ts: waiting for review in #4 (the crew's own pull request from an earlier run)
- AaKTD5C-J7EgO8WEZdLe in YashSoni998265/hono: src/helper/streaming/stream.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKTD5C-J7EgO8WEZdLf in YashSoni998265/hono: src/helper/streaming/stream.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKTD5CvJ7EgO8WEZdLR in YashSoni998265/hono: src/jsx/dom/css.ts: waiting for you: approve 1 mutant (npm run approve)
- AaKTD5CvJ7EgO8WEZdLS in YashSoni998265/hono: src/jsx/dom/css.ts: waiting for you: approve 1 mutant (npm run approve)
- AaKTD5HKJ7EgO8WEZdLy in YashSoni998265/hono: src/client/client.ts: no mutant reaches line 204 (run 2026-12-22: no mutants even in the enclosing function): there is nothing to prove there

## The mutation survey (441 files, riskiest first)

| # | File | Coverage | Cognitive complexity | Risk | Open issues |
| --- | --- | --- | --- | --- | --- |
| 1 | YashSoni998265/actual: packages/loot-core/src/server/importers/ynab5.ts | 27.3% | 298 | 216.65 | 4 |
| 2 | YashSoni998265/actual: packages/loot-core/src/server/accounts/app.ts | 44.5% | 230 | 127.65 | 0 |
| 3 | YashSoni998265/actual: packages/loot-core/src/server/api.ts | 32.5% | 165 | 111.38 | 0 |
| 4 | YashSoni998265/actual: packages/loot-core/src/server/api-automations.ts | 0.2% | 90 | 89.82 | 0 |
| 5 | YashSoni998265/actual: packages/loot-core/src/platform/server/fs/fs.legacy.ts | 0% | 87 | 87 | 1 |
| 6 | YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/storage/opfs-sahpool.ts | 0% | 83 | 83 | 4 |
| 7 | YashSoni998265/actual: packages/loot-core/src/server/budgetfiles/app.ts | 45.2% | 138 | 75.62 | 0 |
| 8 | YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/storage/idb-memory.ts | 0% | 71 | 71 | 2 |
| 9 | YashSoni998265/actual: packages/loot-core/src/platform/server/fs/path-join.ts | 0% | 70 | 70 | 0 |
| 10 | YashSoni998265/actual: packages/loot-core/src/server/transactions/transaction-rules.ts | 77.2% | 289 | 65.89 | 0 |
| 11 | YashSoni998265/actual: packages/loot-core/src/server/accounts/sync.ts | 74.7% | 242 | 61.23 | 0 |
| 12 | YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/storage/absurd-migration.ts | 0% | 57 | 57 | 0 |
| 13 | YashSoni998265/actual: packages/loot-core/src/platform/client/browser-server/coordinator.ts | 88.1% | 456 | 54.26 | 0 |
| 14 | YashSoni998265/actual: packages/loot-core/src/platform/client/browser-preload/worker-bridge.ts | 0% | 53 | 53 | 0 |
| 15 | YashSoni998265/actual: packages/loot-core/src/server/auth/app.ts | 6.1% | 56 | 52.58 | 0 |
| 16 | YashSoni998265/actual: packages/loot-core/src/platform/server/fs/fs.web.ts | 0% | 49 | 49 | 0 |
| 17 | YashSoni998265/actual: packages/loot-core/src/server/cloud-storage.ts | 36.8% | 77 | 48.66 | 0 |
| 18 | YashSoni998265/actual: packages/loot-core/src/platform/client/connection/index.electron.ts | 0% | 46 | 46 | 2 |
| 19 | YashSoni998265/actual: packages/loot-core/src/server/schedules/find-schedules.ts | 0% | 44 | 44 | 0 |
| 20 | YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/engine.sqljs.legacy.ts | 0% | 43 | 43 | 0 |
| 21 | YashSoni998265/actual: packages/loot-core/src/server/rules/action.ts | 64.2% | 118 | 42.24 | 7 |
| 22 | YashSoni998265/actual: packages/loot-core/src/server/main.ts | 10.8% | 47 | 41.92 | 1 |
| 23 | YashSoni998265/actual: packages/loot-core/src/platform/client/connection/index.ts | 9% | 43 | 39.13 | 2 |
| 24 | YashSoni998265/actual: packages/loot-core/src/server/importers/ynab4.ts | 59.3% | 88 | 35.82 | 3 |
| 25 | YashSoni998265/actual: packages/loot-core/src/server/sync/index.ts | 83.9% | 222 | 35.74 | 0 |
| 26 | YashSoni998265/actual: packages/loot-core/src/server/filters/app.ts | 4% | 37 | 35.52 | 0 |
| 27 | YashSoni998265/actual: packages/loot-core/src/server/aql/compiler.ts | 85.3% | 233 | 34.25 | 1 |
| 28 | YashSoni998265/actual: packages/loot-core/src/server/budget/actions.ts | 57.9% | 78 | 32.84 | 2 |
| 29 | YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/engine.wasm.ts | 0% | 32 | 32 | 0 |
| 30 | YashSoni998265/actual: packages/loot-core/src/server/admin/app.ts | 10% | 35 | 31.5 | 0 |
| … | 411 more in survey-plan.json | | | | |
