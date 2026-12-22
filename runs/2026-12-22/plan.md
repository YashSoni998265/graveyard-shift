# Tonight's plan

- **github.com/YashSoni998265/cron-parser** (SonarQube `YashSoni998265_cron-parser`, targets/cron-parser.yml): 2 open issues, 1 file tonight, 0 issues left out
- **github.com/YashSoni998265/actual** (SonarQube `YashSoni998265_actual`, targets/actual.yml): 103 open issues, 22 files tonight, 62 issues left out
- **github.com/YashSoni998265/hono** (SonarQube `YashSoni998265_hono`, targets/hono.yml): 33 open issues, 8 files tonight, 21 issues left out

| # | File | Issues | Coverage | Cognitive complexity | Risk | Why |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | YashSoni998265/actual: packages/loot-core/src/server/main.ts | 1 (typescript:S8786 ×1) | 10.8% | 47 | 41.92 | Fixes a backtracking-prone regex at line 104 in a file that is 10.8% covered and has cognitive complexity 47; merge with care. |
| 2 | YashSoni998265/hono: src/jsx/dom/render.ts | 2 (typescript:S9383 ×2) | 98.6% | 461 | 6.45 | Two promise-handling warnings (lines 634, 920) in a very complex file (complexity 461) that is 98.6% covered; fixing them reduces silent async failure risk. |
| 3 | YashSoni998265/cron-parser: src/CronExpressionParser.ts | 2 (typescript:S7773 ×2) | 100% | 85 | 0 | Two issues at line 519 use the global isNaN, which coerces its argument; Number.isNaN is stricter, and the file's high complexity (85) and full test coverage make this a safe, contained change. |
| 4 | YashSoni998265/actual: packages/loot-core/src/server/importers/ynab4.ts | 3 (typescript:S8786 ×2, typescript:S7773 ×1) | 59.3% | 88 | 35.82 | Fixes two backtracking-prone regexes and a parseInt call in a 59.3% covered file with cognitive complexity 88, so review the parsing logic closely. |
| 5 | YashSoni998265/hono: src/middleware/ip-restriction/index.ts | 1 (typescript:S7773 ×1) | 94.2% | 103 | 5.97 | A parseInt call at line 45 in IP restriction middleware, 94.2% covered; switching to Number.parseInt is a small, low-risk cleanup. |
| 6 | YashSoni998265/actual: packages/loot-core/src/server/preferences/app.ts | 1 (typescript:S3516 ×1) | 28.1% | 34 | 24.45 | Refactors a function at line 79 that always returns the same value, a blocker in a 28.1% covered file with complexity 34. |
| 7 | YashSoni998265/hono: src/jsx/utils.ts | 2 (typescript:S2310 ×1, typescript:S5850 ×1) | 96.4% | 75 | 2.7 | An unused reassignment of 'i' and ambiguous regex precedence at line 21 in this 96.4%-covered file (complexity 75); both are small reliability fixes. |
| 8 | YashSoni998265/actual: packages/loot-core/src/shared/rules.ts | 1 (typescript:S7773 ×1) | 21.3% | 28 | 22.04 | Switches parseFloat to Number.parseFloat at line 200 in a 21.3% covered shared rules file with cognitive complexity 28; a low-risk change. |
| 9 | YashSoni998265/hono: src/client/client.ts | 1 (typescript:S8786 ×1) | 97.2% | 90 | 2.52 | A regex at line 204 with super-linear backtracking in this 97.2%-covered client file (complexity 90); simplifying it reduces that regex's runtime cost. |
| 10 | YashSoni998265/actual: packages/loot-core/src/server/rules/condition.ts | 1 (typescript:S3516 ×1) | 79.4% | 98 | 20.19 | Refactors a function at line 93 that always returns the same value, in a well-covered (79.4%) file with cognitive complexity 98. |
| 11 | YashSoni998265/hono: src/utils/jwt/jws.ts | 1 (typescript:S8786 ×1) | 89.7% | 20 | 2.06 | A backtracking-prone regex at line 51 in JWT signing code, 89.7% covered with low complexity (20); a contained fix worth merging. |
| 12 | YashSoni998265/actual: packages/loot-core/src/shared/schedules.ts | 8 (typescript:S6959 ×1, typescript:S7773 ×7) | 95.6% | 138 | 6.07 | Eight low-risk fixes: parseInt calls and one reduce without an initial value, in a 95.6% covered file with complexity 138. |
| 13 | YashSoni998265/hono: src/helper/streaming/stream.ts | 2 (typescript:S9383 ×2) | 89.3% | 12 | 1.28 | Two promise-handling warnings at lines 26 and 40 in a streaming helper (complexity 12, 89.3% covered); small, contained reliability fixes. |
| 14 | YashSoni998265/actual: packages/loot-core/src/server/transactions/import/qif2json.ts | 1 (typescript:S7773 ×1) | 65.9% | 17 | 5.8 | Switches parseFloat to Number.parseFloat at line 100 in a 65.9% covered QIF parser with cognitive complexity 17; a small, safe change. |
| 15 | YashSoni998265/hono: src/helper/streaming/sse.ts | 2 (typescript:S9383 ×2) | 94.4% | 16 | 0.9 | Two unhandled promises at lines 67 and 98 in the SSE streaming helper, 94.4% covered with modest complexity (16); fixes improve async error handling. |
| 16 | YashSoni998265/actual: packages/loot-core/src/server/budget/base.ts | 2 (typescript:S7773 ×2) | 93.4% | 81 | 5.35 | Two parseInt-to-Number.parseInt swaps at lines 155 and 413 in a 93.4% covered budget file with cognitive complexity 81. |
| 17 | YashSoni998265/hono: src/router/reg-exp-router/trie.ts | 1 (typescript:S8786 ×1) | 95% | 15 | 0.75 | A super-linear regex at line 29 in the reg-exp router trie, 95% covered with complexity 15; simplifying it reduces route matching runtime cost. |
| 18 | YashSoni998265/actual: packages/loot-core/src/server/migrate/migrations.ts | 1 (typescript:S7773 ×1) | 78.6% | 21 | 4.49 | Swaps parseInt for Number.parseInt at line 43 in a 78.6% covered migrations file; a small change to a core migration path. |
| 19 | YashSoni998265/actual: packages/loot-core/src/server/transactions/import/xlsx2csv.ts | 1 (typescript:S8786 ×1) | 91.2% | 49 | 4.31 | Simplifies a backtracking-prone regex at line 40 in a 91.2% covered spreadsheet importer with cognitive complexity 49. |
| 20 | YashSoni998265/actual: packages/loot-core/src/server/spreadsheet/globals.ts | 2 (typescript:S7773 ×2) | 50% | 4 | 2 | Replaces parseFloat and global isNaN with Number equivalents at lines 5 and 6; file is 50% covered with complexity 4. |
| 21 | YashSoni998265/actual: packages/loot-core/src/server/forecast/forecast-projection.ts | 1 (typescript:S6959 ×1) | 93.5% | 20 | 1.3 | Adds an initial value to a reduce() call at line 46, avoiding a TypeError on empty arrays in a 93.5% covered forecast file. |
| 22 | YashSoni998265/actual: packages/loot-core/src/server/migrate/schema-diff.ts | 3 (typescript:S8786 ×1, typescript:S2871 ×2) | 98.2% | 61 | 1.1 | Fixes a backtracking-prone regex at line 40 and adds localeCompare comparators to two sorts at lines 84 and 151 in a 98.2% covered file. |
| 23 | YashSoni998265/actual: packages/loot-core/src/server/transactions/import/ofx2json.ts | 2 (typescript:S8786 ×2) | 95.2% | 14 | 0.67 | Simplifies two backtracking-prone regexes at lines 25 and 27 in a 95.2% covered OFX parser with cognitive complexity 14. |
| 24 | YashSoni998265/actual: packages/loot-core/src/server/tests/mockSyncServer.ts | 1 (typescript:S7773 ×1) | 81.1% | 3 | 0.57 | Swaps parseFloat for Number.parseFloat at line 36 in a 81.1% covered test helper; low-risk, as it only touches test code. |
| 25 | YashSoni998265/actual: packages/loot-core/src/server/rules/handlebars-helpers.ts | 1 (typescript:S7727 ×1) | 98.3% | 33 | 0.56 | Stops passing function fn directly to reduce() at line 19 in a 98.3% covered helpers file, a reliability and maintainability fix. |
| 26 | YashSoni998265/actual: packages/loot-core/src/server/accounts/title/index.ts | 1 (typescript:S7737 ×1) | 90.7% | 6 | 0.56 | Replaces an object literal default for options at line 33 in a 90.7% covered accounts title module with cognitive complexity 6. |
| 27 | YashSoni998265/actual: packages/loot-core/src/server/sync/serialization.ts | 1 (typescript:S7773 ×1) | 94.7% | 9 | 0.48 | Swaps parseFloat for Number.parseFloat at line 47 in a 94.7% covered sync serialization file with cognitive complexity 9. |
| 28 | YashSoni998265/actual: packages/loot-core/src/shared/tags.ts | 1 (typescript:S8786 ×1) | 95% | 9 | 0.45 | Simplifies a backtracking-prone regex at line 11 in a 95% covered shared tags file with cognitive complexity 9. |
| 29 | YashSoni998265/actual: packages/loot-core/src/shared/async.ts | 1 (typescript:S6544 ×1) | 100% | 5 | 0 | Fixes a non-Promise value used in a boolean conditional at line 50, in a fully covered (100%) shared async helper. |
| 30 | YashSoni998265/actual: packages/loot-core/src/platform/server/asyncStorage/index.ts | 6 (typescript:S6671 ×6) | 0% | 0 | 0 | Six promise rejections at lines 18 to 116 reject with non-Error values; this file has 0% test coverage, so verify behavior by hand. |
| 31 | YashSoni998265/actual: packages/loot-core/src/types/handlers.ts | 1 (typescript:S4335 ×1) | — | 0 | 0 | Removes or corrects a memberless type intersection at line 28 in the handlers type file, a type-level change with no runtime effect. |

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

## Left out (83 issues)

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
- AaKAK-M6a4-zqrQvUECn in YashSoni998265/actual: packages/loot-core/src/server/budget/schedule-template.ts: waiting for you: approve 1 mutant (npm run approve)
- AaKAK-ROa4-zqrQvUED2 in YashSoni998265/actual: packages/loot-core/src/shared/formulas/customFunctions.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-ROa4-zqrQvUED3 in YashSoni998265/actual: packages/loot-core/src/shared/formulas/customFunctions.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-ROa4-zqrQvUED4 in YashSoni998265/actual: packages/loot-core/src/shared/formulas/customFunctions.ts: waiting for you: approve 2 mutants (npm run approve)
- AaKAK-ROa4-zqrQvUED5 in YashSoni998265/actual: packages/loot-core/src/shared/formulas/customFunctions.ts: waiting for you: approve 2 mutants (npm run approve)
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
- AaKTD5CvJ7EgO8WEZdLR in YashSoni998265/hono: src/jsx/dom/css.ts: waiting for you: approve 1 mutant (npm run approve)
- AaKTD5CvJ7EgO8WEZdLS in YashSoni998265/hono: src/jsx/dom/css.ts: waiting for you: approve 1 mutant (npm run approve)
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
