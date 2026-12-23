# Tonight's plan

- **github.com/YashSoni998265/hono** (SonarQube `YashSoni998265_hono`, targets/hono.yml): 25 open issues, 1 file tonight, 9 issues left out

| # | File | Issues | Coverage | Cognitive complexity | Risk | Why |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | YashSoni998265/hono: src/jsx/children.ts | 2 (typescript:S7727 ×2) | 100% | 2 | 0 | Two SonarQube reliability and maintainability issues at lines 7 and 9 pass a function directly to map and forEach, which can break if callbacks gain extra arguments; the file has 100% test coverage a… |

## Waiting for review (2 pull requests from earlier runs; watch mode checks them every 15 min)

- #4 YashSoni998265/hono: src/jsx/base.ts (graveyard/hono-src-jsx-base)
- #3 YashSoni998265/hono: src/middleware/body-limit/index.ts (graveyard/hono-src-middleware-body-limit-index)

## Left out from earlier runs' records

No mutant reaches these issues' lines, so there is nothing to prove there: 1 issue.

- AaKTD5HKJ7EgO8WEZdLy in YashSoni998265/hono: src/client/client.ts lines 155-249; run 2026-12-22: no mutants even in the enclosing function

## Left out (9 issues)

- AaKTD5FOJ7EgO8WEZdLm in YashSoni998265/hono: src/middleware/body-limit/index.ts: waiting for review in #3 (the crew's own pull request from an earlier run)
- AaKTD5FOJ7EgO8WEZdLl in YashSoni998265/hono: src/middleware/body-limit/index.ts: waiting for review in #3 (the crew's own pull request from an earlier run)
- AaKTD5C5J7EgO8WEZdLa in YashSoni998265/hono: src/jsx/base.ts: waiting for review in #4 (the crew's own pull request from an earlier run)
- AaKTD5C5J7EgO8WEZdLb in YashSoni998265/hono: src/jsx/base.ts: waiting for review in #4 (the crew's own pull request from an earlier run)
- AaKTD5C-J7EgO8WEZdLe in YashSoni998265/hono: src/helper/streaming/stream.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKTD5C-J7EgO8WEZdLf in YashSoni998265/hono: src/helper/streaming/stream.ts: waiting for you: approve 3 mutants (npm run approve)
- AaKTD5CvJ7EgO8WEZdLR in YashSoni998265/hono: src/jsx/dom/css.ts: waiting for you: approve 1 mutant (npm run approve)
- AaKTD5CvJ7EgO8WEZdLS in YashSoni998265/hono: src/jsx/dom/css.ts: waiting for you: approve 1 mutant (npm run approve)
- AaKTD5HKJ7EgO8WEZdLy in YashSoni998265/hono: src/client/client.ts: no mutant reaches line 204 (run 2026-12-22: no mutants even in the enclosing function): there is nothing to prove there
