# practice/

A tiny TypeScript repo inside Graveyard Shift, for `npm run night -- --practice` and the crew's own proof tests
(`test/practice.proof.test.ts`). It has its own `package.json`, Vitest and Stryker: Stryker is installed here, never
in the crew itself.

- `src/pricing.ts`, `src/text.ts`: a few small functions.
- `test/`: their tests, **weak on purpose**. No test sits on a boundary, so Stryker's `>=` → `>` and `<=` → `<`
  mutants survive in `discountRate`, `shippingCost` and `truncate`.
- `issues.json`: a saved SonarQube `api/issues/search` response with five issues on those functions (rule,
  message, text range, impacts). Two of them point at lines with no mutants: one inside `subtotal` (the crew
  widens it to the function) and one on an import (nothing to prove, so the crew refuses the file).

```sh
npm ci            # in practice/
npm test
npm run mutate    # full Stryker run; the report lands in reports/mutation/
```

`node scripts/practice-task-a.ts` (from the repo root) runs one real task A here: Break #1, start-fix, the Writer
(Tirion, headless) and the Prover, logging to `runs/practice/`.

practice/ is kept out of the crew's own lint, typecheck and SonarQube analysis.
