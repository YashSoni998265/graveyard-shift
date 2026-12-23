# Tonight's plan

- **github.com/YashSoni998265/hono** (SonarQube `YashSoni998265_hono`, targets/hono.yml): 39 open issues, 1 file tonight, 0 issues left out

| # | File | Issues | Coverage | Cognitive complexity | Risk | Why |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | YashSoni998265/hono: src/jsx/hooks/index.ts | 6 (typescript:S9383 ×6) | 95.7% | 71 | 3.05 | Six unhandled-Promise reliability warnings (S9383) sit in this hooks file, which has high cognitive complexity (71) and 95.7% test coverage, so a rejected promise here could slip through quietly. |

## Left out (0 issues)

