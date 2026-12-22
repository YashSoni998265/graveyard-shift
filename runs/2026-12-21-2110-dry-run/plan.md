# Tonight's plan (dry run: no pull requests)

- **github.com/YashSoni998265/cron-parser** (SonarQube `YashSoni998265_cron-parser`, targets/cron-parser.yml): 2 open issues, 1 file tonight, 0 issues left out
- **github.com/YashSoni998265/actual** (SonarQube `YashSoni998265_actual`, targets/actual.yml): 103 open issues, 30 files tonight, 34 issues left out
- **github.com/YashSoni998265/hono** (SonarQube `YashSoni998265_hono`, targets/hono.yml): 33 open issues, 8 files tonight, 20 issues left out

| # | File | Issues | Coverage | Cognitive complexity | Risk | Why |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | YashSoni998265/actual: packages/loot-core/src/server/rules/action.ts | 6 (typescript:S7773 ×6) | 64.2% | 118 | 42.24 | Six parseFloat and isNaN calls in a file with complexity 118 and 64% coverage; the global forms coerce values silently, so the Number variants are safer. |
| 2 | YashSoni998265/hono: src/jsx/dom/css.ts | 2 (typescript:S2310 ×1, typescript:S9383 ×1) | 78.4% | 37 | 7.99 | Two reliability issues here: a reassigned loop variable at line 39 and an unhandled promise at line 95, in a file with 37 cognitive complexity and 78.4% coverage. |
| 3 | YashSoni998265/cron-parser: src/CronExpressionParser.ts | 2 (typescript:S7773 ×2) | 100% | 85 | 0 | Two global isNaN calls at line 519 can coerce non-numeric input, so swapping to Number.isNaN removes a reliability risk in a file with cognitive complexity 85 and full test coverage. |
| 4 | YashSoni998265/actual: packages/loot-core/src/server/main.ts | 1 (typescript:S8786 ×1) | 10.8% | 47 | 41.92 | A regex at line 104 backtracks super-linearly, and the file is only 10.8% covered at complexity 47, so the change is risky to verify. |
| 5 | YashSoni998265/hono: src/jsx/dom/render.ts | 2 (typescript:S9383 ×2) | 98.6% | 461 | 6.45 | Unhandled or unawaited promises at lines 634 and 920 could hide async failures in this very complex renderer (complexity 461), though coverage is high at 98.6%. |
| 6 | YashSoni998265/actual: packages/loot-core/src/server/importers/ynab4.ts | 3 (typescript:S8786 ×2, typescript:S7773 ×1) | 59.3% | 88 | 35.82 | Two backtracking regexes and a global parseInt in an import path with complexity 88 and 59% coverage; a slow regex can stall large imports. |
| 7 | YashSoni998265/hono: src/middleware/ip-restriction/index.ts | 1 (typescript:S7773 ×1) | 94.2% | 103 | 5.97 | Switches parseInt to Number.parseInt at line 45 for clarity and consistency; a small, low-risk fix in a file with 94.2% coverage. |
| 8 | YashSoni998265/actual: packages/loot-core/src/shared/util.ts | 10 (typescript:S7773 ×9, typescript:S7737 ×1) | 66.4% | 79 | 26.54 | Ten fixes across shared helpers at complexity 79 and 66% coverage, mainly global parse and isNaN calls plus an object-literal default parameter. |
| 9 | YashSoni998265/hono: src/jsx/utils.ts | 2 (typescript:S2310 ×1, typescript:S5850 ×1) | 96.4% | 75 | 2.7 | Fixes an accidental reassignment of a loop variable at line 148 and an ambiguous regex precedence at line 21, in a file with 96.4% coverage. |
| 10 | YashSoni998265/actual: packages/loot-core/src/server/preferences/app.ts | 1 (typescript:S3516 ×1) | 28.1% | 34 | 24.45 | A blocker where a function always returns the same value, so the logic may be dead or wrong; complexity 34 with only 28% coverage. |
| 11 | YashSoni998265/hono: src/client/client.ts | 1 (typescript:S8786 ×1) | 97.2% | 90 | 2.52 | Line 204 has a regex with super-linear backtracking that can slow down runtime; the file has 97.2% coverage and complexity 90. |
| 12 | YashSoni998265/actual: packages/loot-core/src/shared/rules.ts | 1 (typescript:S7773 ×1) | 21.3% | 28 | 22.04 | One global parseFloat call in a rules helper with 21% coverage; a small, low-risk change, but the file is lightly tested. |
| 13 | YashSoni998265/hono: src/utils/jwt/jws.ts | 1 (typescript:S8786 ×1) | 89.7% | 20 | 2.06 | Line 51 has a backtracking-prone regex that can run slowly on crafted input, in a JWT signing path with 89.7% coverage. |
| 14 | YashSoni998265/actual: packages/loot-core/src/server/db/index.ts | 2 (typescript:S7773 ×1, typescript:S7737 ×1) | 72% | 74 | 20.72 | A global parseInt and an object-literal default in the database index, which has 72% coverage and complexity 74. |
| 15 | YashSoni998265/hono: src/helper/streaming/stream.ts | 2 (typescript:S9383 ×2) | 89.3% | 12 | 1.28 | Two unhandled promises at lines 26 and 40 could fail silently during streaming; the file is fairly simple (complexity 12) with 89.3% coverage. |
| 16 | YashSoni998265/actual: packages/loot-core/src/server/rules/condition.ts | 1 (typescript:S3516 ×1) | 79.4% | 98 | 20.19 | A blocker where a function always returns the same value at line 93; complexity is 98, though coverage is good at 79%. |
| 17 | YashSoni998265/hono: src/helper/streaming/sse.ts | 2 (typescript:S9383 ×2) | 94.4% | 16 | 0.9 | Two unhandled promises at lines 67 and 98 could drop errors in server-sent event streaming; complexity is modest at 16 with 94.4% coverage. |
| 18 | YashSoni998265/actual: packages/loot-core/src/server/transactions/import/parse-file.ts | 2 (typescript:S7773 ×2) | 80.5% | 67 | 13.06 | Global parseFloat and isNaN in the import parser, which handles user-supplied amounts; the file is 80% covered at complexity 67. |
| 19 | YashSoni998265/actual: packages/loot-core/src/shared/transactions.ts | 1 (typescript:S3516 ×1) | 81.4% | 65 | 12.09 | A blocker where a function always returns the same value at line 253; complexity 65 with 81% coverage. |
| 20 | YashSoni998265/actual: packages/loot-core/src/server/budget/schedule-template.ts | 1 (typescript:S6959 ×1) | 94.9% | 159 | 8.11 | A reduce call at line 415 has no initial value, so an empty input can fail; the file is 95% covered but has complexity 159. |
| 21 | YashSoni998265/actual: packages/loot-core/src/shared/formulas/customFunctions.ts | 4 (typescript:S8786 ×2, typescript:S7773 ×2) | 82.8% | 44 | 7.57 | Two backtracking regexes and two global isNaN calls in formula functions; the file has 83% coverage and complexity 44. |
| 22 | YashSoni998265/actual: packages/loot-core/src/shared/schedules.ts | 8 (typescript:S6959 ×1, typescript:S7773 ×7) | 95.6% | 138 | 6.07 | Eight fixes, including a reduce without an initial value and several global parseInt calls, in a file with complexity 138 and 96% coverage. |
| 23 | YashSoni998265/actual: packages/loot-core/src/server/transactions/import/qif2json.ts | 1 (typescript:S7773 ×1) | 65.9% | 17 | 5.8 | A single global parseFloat call in the QIF parser, which has 66% coverage at a low complexity of 17. |
| 24 | YashSoni998265/actual: packages/loot-core/src/server/budget/base.ts | 2 (typescript:S7773 ×2) | 93.4% | 81 | 5.35 | Two global parseInt calls in the budget base module, which is 93% covered but has complexity 81. |
| 25 | YashSoni998265/actual: packages/loot-core/src/server/transactions/import/xmlcamt2json.ts | 2 (typescript:S7773 ×1, typescript:S2137 ×1) | 92.3% | 60 | 4.62 | An isNaN call and a parameter named Date that shadows the global; the file is 92% covered at complexity 60. |
| 26 | YashSoni998265/actual: packages/loot-core/src/server/migrate/migrations.ts | 1 (typescript:S7773 ×1) | 78.6% | 21 | 4.49 | A global parseInt in migration code at line 43; the file is 79% covered at complexity 21. |
| 27 | YashSoni998265/actual: packages/loot-core/src/server/transactions/import/xlsx2csv.ts | 1 (typescript:S8786 ×1) | 91.2% | 49 | 4.31 | A backtracking regex at line 40 in the spreadsheet importer; the file is 91% covered at complexity 49. |
| 28 | YashSoni998265/actual: packages/loot-core/src/server/spreadsheet/globals.ts | 2 (typescript:S7773 ×2) | 50% | 4 | 2 | Global parseFloat and isNaN calls in spreadsheet globals; the file is 50% covered at a low complexity of 4. |
| 29 | YashSoni998265/actual: packages/loot-core/src/server/forecast/forecast-projection.ts | 1 (typescript:S6959 ×1) | 93.5% | 20 | 1.3 | A reduce call at line 46 has no initial value, so an empty array throws; the file is 94% covered at complexity 20. |
| 30 | YashSoni998265/actual: packages/loot-core/src/server/migrate/schema-diff.ts | 3 (typescript:S8786 ×1, typescript:S2871 ×2) | 98.2% | 61 | 1.1 | Two sorts lack a localeCompare comparator, so alphabetical order may vary by environment; the file is 98% covered at complexity 61. |
| 31 | YashSoni998265/actual: packages/loot-core/src/server/transactions/import/ofx2json.ts | 2 (typescript:S8786 ×2) | 95.2% | 14 | 0.67 | Two backtracking regexes at lines 25 and 27 in the OFX parser; the file is 95% covered at complexity 14. |
| 32 | YashSoni998265/actual: packages/loot-core/src/server/tests/mockSyncServer.ts | 1 (typescript:S7773 ×1) | 81.1% | 3 | 0.57 | A single global parseFloat call in a test helper; the change is small and the file is 81% covered at complexity 3. |
| 33 | YashSoni998265/actual: packages/loot-core/src/server/rules/handlebars-helpers.ts | 1 (typescript:S7727 ×1) | 98.3% | 33 | 0.56 | A function is passed directly to reduce, which can pass extra arguments unexpectedly; the file is 98% covered at complexity 33. |
| 34 | YashSoni998265/actual: packages/loot-core/src/server/accounts/title/index.ts | 1 (typescript:S7737 ×1) | 90.7% | 6 | 0.56 | An object-literal default parameter at line 33; the file is 91% covered at a low complexity of 6. |
| 35 | YashSoni998265/actual: packages/loot-core/src/server/sync/serialization.ts | 1 (typescript:S7773 ×1) | 94.7% | 9 | 0.48 | A global parseFloat call in sync serialization; the file is 95% covered at a low complexity of 9. |
| 36 | YashSoni998265/actual: packages/loot-core/src/shared/tags.ts | 1 (typescript:S8786 ×1) | 95% | 9 | 0.45 | A backtracking regex at line 11 in tag handling; the file is 95% covered at a low complexity of 9. |
| 37 | YashSoni998265/actual: packages/loot-core/src/shared/async.ts | 1 (typescript:S6544 ×1) | 100% | 5 | 0 | A non-Promise value is used in a boolean condition at line 50; the file is fully covered at complexity 5. |
| 38 | YashSoni998265/actual: packages/loot-core/src/platform/server/asyncStorage/index.ts | 6 (typescript:S6671 ×6) | 0% | 0 | 0 | Six promise rejections use non-Error reasons, and the file has 0% test coverage, so these paths are unverified. |
| 39 | YashSoni998265/actual: packages/loot-core/src/types/handlers.ts | 1 (typescript:S4335 ×1) | — | 0 | 0 | A type with no members or an intersection that should be changed at line 28; this is a type-only declaration file. |

## Waiting for review (8 pull requests from earlier runs; watch mode checks them every 15 min)

- #8 YashSoni998265/actual: src/server/models.ts (graveyard/actual-src-server-models)
- #7 YashSoni998265/actual: src/server/schedules/app.ts (graveyard/actual-src-server-schedules-app)
- #6 YashSoni998265/actual: src/server/budget/cleanup-template.ts (graveyard/actual-src-server-budget-cleanup-template)
- #5 YashSoni998265/actual: src/server/budget/actions.ts (graveyard/actual-src-server-budget-actions)
- #4 YashSoni998265/actual: src/server/aql/compiler.ts (graveyard/actual-src-server-aql-compiler)
- #3 YashSoni998265/actual: src/server/importers/ynab5.ts (graveyard/actual-src-server-importers-ynab5)
- #4 YashSoni998265/hono: src/jsx/base.ts (graveyard/hono-src-jsx-base)
- #3 YashSoni998265/hono: src/middleware/body-limit/index.ts (graveyard/hono-src-middleware-body-limit-index)

## Left out from earlier runs' records

The files take turns between the repos, each repo's files in its own ranking.

No test reaches these files, so their file jobs would give up at once (a person adds a test first): 6 files.

- YashSoni998265/actual: src/platform/server/sqlite/storage/opfs-sahpool.ts: 4 issues; run 2026-12-20-2245: the survey: no tests reach it with this target's test command (corepack yarn vitest --run): Stryker's test run found no test that imports it
- YashSoni998265/actual: src/platform/server/fs/fs.legacy.ts: 1 issue; run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”
- YashSoni998265/actual: src/platform/server/sqlite/storage/idb-memory.ts: 2 issues; run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”
- YashSoni998265/actual: src/platform/server/sqlite/wasm.ts: 1 issue; run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”
- YashSoni998265/actual: src/platform/client/connection/index.electron.ts: 2 issues; run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”
- YashSoni998265/actual: src/platform/server/indexeddb/index.ts: 3 issues; run 2026-12-20-2245: Stryker: “failed to find test files related to mutated files”

No mutant reaches these issues' lines, so there is nothing to prove there: 4 issues.

- AaKAK-Q8a4-zqrQvUEDj in YashSoni998265/actual: src/platform/client/connection/index.ts lines 205-210; run 2026-12-20-2245: no mutants even in the enclosing function
- AaKAK-Q8a4-zqrQvUEDk in YashSoni998265/actual: src/platform/client/connection/index.ts lines 205-210; run 2026-12-20-2245: no mutants even in the enclosing function
- AaKAK-RLa4-zqrQvUED1 in YashSoni998265/actual: src/shared/test-helpers.ts line 3; run 2026-12-20-2245: no mutants, outside every function
- AaKAK-Qia4-zqrQvUEDP in YashSoni998265/actual: src/server/main.ts line 53; run 2026-12-20-2245: no mutants, outside every function

## Left out (54 issues)

- AaKAK-Pxa4-zqrQvUEC9 in YashSoni998265/actual: packages/loot-core/src/server/migrate/cli.ts: has a SECURITY impact: a person handles it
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
- AaKAK-Qxa4-zqrQvUEDW in YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/storage/opfs-sahpool.ts: no test reaches it (run 2026-12-20-2245: the survey: no tests reach it with this target's test command (corepack yarn vitest --run): Stryker's test run found no test that imports it): its file job would give up at once; a person adds a test first
- AaKAK-Qxa4-zqrQvUEDV in YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/storage/opfs-sahpool.ts: no test reaches it (run 2026-12-20-2245: the survey: no tests reach it with this target's test command (corepack yarn vitest --run): Stryker's test run found no test that imports it): its file job would give up at once; a person adds a test first
- AaKAK-Qxa4-zqrQvUEDX in YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/storage/opfs-sahpool.ts: no test reaches it (run 2026-12-20-2245: the survey: no tests reach it with this target's test command (corepack yarn vitest --run): Stryker's test run found no test that imports it): its file job would give up at once; a person adds a test first
- AaKAK-Qxa4-zqrQvUEDY in YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/storage/opfs-sahpool.ts: no test reaches it (run 2026-12-20-2245: the survey: no tests reach it with this target's test command (corepack yarn vitest --run): Stryker's test run found no test that imports it): its file job would give up at once; a person adds a test first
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
- AaKTD5FOJ7EgO8WEZdLl in YashSoni998265/hono: src/middleware/body-limit/index.ts: waiting for review in #3 (the crew's own pull request from an earlier run)
- AaKTD5C5J7EgO8WEZdLa in YashSoni998265/hono: src/jsx/base.ts: waiting for review in #4 (the crew's own pull request from an earlier run)
- AaKTD5C5J7EgO8WEZdLb in YashSoni998265/hono: src/jsx/base.ts: waiting for review in #4 (the crew's own pull request from an earlier run)
- AaKTD5G7J7EgO8WEZdLv in YashSoni998265/hono: src/router/reg-exp-router/trie.ts: over max_prs_per_night
- AaKTD5G-J7EgO8WEZdLw in YashSoni998265/hono: src/router/trie-router/node.ts: over max_prs_per_night
- AaKTD5E9J7EgO8WEZdLj in YashSoni998265/hono: src/helper/css/index.ts: over max_prs_per_night
- AaKTD5GiJ7EgO8WEZdLt in YashSoni998265/hono: src/utils/url.ts: over max_prs_per_night
- AaKTD5GiJ7EgO8WEZdLs in YashSoni998265/hono: src/utils/url.ts: over max_prs_per_night
- AaKTD5DxJ7EgO8WEZdLg in YashSoni998265/hono: src/helper/streaming/utils.ts: over max_prs_per_night
- AaKTD5GfJ7EgO8WEZdLr in YashSoni998265/hono: src/utils/html.ts: over max_prs_per_night
- AaKTD5CwJ7EgO8WEZdLT in YashSoni998265/hono: src/jsx/dom/components.ts: over max_prs_per_night
- AaKTD5GHJ7EgO8WEZdLq in YashSoni998265/hono: src/utils/cookie.ts: over max_prs_per_night
- AaKTD5HEJ7EgO8WEZdLx in YashSoni998265/hono: src/hono-base.ts: over max_prs_per_night
- AaKTD5FQJ7EgO8WEZdLo in YashSoni998265/hono: src/middleware/logger/index.ts: over max_prs_per_night
- AaKTD5FQJ7EgO8WEZdLn in YashSoni998265/hono: src/middleware/logger/index.ts: over max_prs_per_night
- AaKTD5CfJ7EgO8WEZdLQ in YashSoni998265/hono: src/jsx/dom/hooks/index.ts: over max_prs_per_night
- AaKTD5C6J7EgO8WEZdLc in YashSoni998265/hono: src/jsx/children.ts: over max_prs_per_night
- AaKTD5C6J7EgO8WEZdLd in YashSoni998265/hono: src/jsx/children.ts: over max_prs_per_night
- AaKTD5G5J7EgO8WEZdLu in YashSoni998265/hono: src/utils/headers.ts: over max_prs_per_night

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
| 22 | YashSoni998265/actual: packages/loot-core/src/server/main.ts | 10.8% | 47 | 41.92 | 2 |
| 23 | YashSoni998265/actual: packages/loot-core/src/platform/client/connection/index.ts | 9% | 43 | 39.13 | 2 |
| 24 | YashSoni998265/actual: packages/loot-core/src/server/importers/ynab4.ts | 59.3% | 88 | 35.82 | 3 |
| 25 | YashSoni998265/actual: packages/loot-core/src/server/sync/index.ts | 83.9% | 222 | 35.74 | 0 |
| 26 | YashSoni998265/actual: packages/loot-core/src/server/filters/app.ts | 4% | 37 | 35.52 | 0 |
| 27 | YashSoni998265/actual: packages/loot-core/src/server/aql/compiler.ts | 85.3% | 233 | 34.25 | 1 |
| 28 | YashSoni998265/actual: packages/loot-core/src/server/budget/actions.ts | 57.9% | 78 | 32.84 | 2 |
| 29 | YashSoni998265/actual: packages/loot-core/src/platform/server/sqlite/engine.wasm.ts | 0% | 32 | 32 | 0 |
| 30 | YashSoni998265/actual: packages/loot-core/src/server/admin/app.ts | 10% | 35 | 31.5 | 0 |
| … | 411 more in survey-plan.json | | | | |
