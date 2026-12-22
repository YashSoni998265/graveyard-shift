# Hand-back 1 of 2: task B on `src/server/importers/ynab4.ts` is not done yet

Your last run did not pass. Keep working in the same work folder: your earlier changes are still there.

The checks that failed:

- changed_lines_caught failed: src/server/importers/ynab4.ts:511:37 in parseFile. Changing the regex /(?:^|\/)([^/]*\.ynab4)/ to /(?:^|\/)([/]*\.ynab4)/ makes no test fail. Add a test that imports a YNAB4 file whose path has a folder name ending in .ynab4, for example 'My Budget~abc.ynab4/data/...'. It should assert on the parsed output that depends on that folder name. Do not assert which calls ar…

The rules of task B have not changed. Don't commit and don't push: the crew does that.

Finish with a short summary of what you changed this time.
