# Hand-back 2 of 2: task A on `src/server/transactions/import/xmlcamt2json.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- xmlcamt2json.ts:106:10 (getDtOrDtTm, `Date?.Dt` → `Date.Dt`) still survives. No input reaches it, because the `if (!Date) return null` guard on line 100 returns first, so a person should review this mutant instead of the Writer adding another test.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
