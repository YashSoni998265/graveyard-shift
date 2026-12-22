# Hand-back 1 of 2: task A on `src/server/transactions/import/xmlcamt2json.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- src/server/transactions/import/xmlcamt2json.ts:106:10 (getDtOrDtTm, `Date?.Dt` → `Date.Dt`) still survives. Add a test in xmlcamt2json.test.ts with an entry that has neither ValDt nor BookgDt, and assert what the importer returns for it. If the date is missing, the original code does not throw, but the mutant would throw a TypeError.

The rules of task A have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
