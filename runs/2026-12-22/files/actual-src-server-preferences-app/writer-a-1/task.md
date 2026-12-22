# Task A: strengthen the tests for `src/server/preferences/app.ts`

You are the Writer of Graveyard Shift, working unattended in this repository (the package folder is `packages/loot-core`).
Nobody can answer questions during this run: do the work, then stop.

Stryker planted small bugs (mutants) in `src/server/preferences/app.ts` on line 79-149, and the tests did not notice these:

- line 80, in saveGlobalPrefs: `!prefs` → `false` (ConditionalExpression, Survived)
- line 80, in saveGlobalPrefs: `{ return 'ok'; }` → `{}` (BlockStatement, NoCoverage)
- line 81, in saveGlobalPrefs: `'ok'` → `""` (StringLiteral, NoCoverage)
- line 84, in saveGlobalPrefs: `prefs.maxMonths !== undefined` → `false` (ConditionalExpression, Survived)
- line 84, in saveGlobalPrefs: `prefs.maxMonths !== undefined` → `true` (ConditionalExpression, Survived)
- line 84, in saveGlobalPrefs: `prefs.maxMonths !== undefined` → `prefs.maxMonths === undefined` (EqualityOperator, Survived)
- line 84, in saveGlobalPrefs: `{ await asyncStorage.setItem('max-months', '' + prefs.maxMonths); }` → `{}` (BlockStatement, NoCoverage)
- line 85, in saveGlobalPrefs: `'max-months'` → `""` (StringLiteral, NoCoverage)
- line 85, in saveGlobalPrefs: `''` → `"Stryker was here!"` (StringLiteral, NoCoverage)
- line 87, in saveGlobalPrefs: `prefs.categoryExpandedState !== undefined` → `false` (ConditionalExpression, Survived)
- line 87, in saveGlobalPrefs: `prefs.categoryExpandedState !== undefined` → `true` (ConditionalExpression, Survived)
- line 87, in saveGlobalPrefs: `prefs.categoryExpandedState !== undefined` → `prefs.categoryExpandedState === undefined` (EqualityOperator, Survived)
- line 87, in saveGlobalPrefs: `{ await asyncStorage.setItem( 'category-expanded-state', '' + prefs.categoryExpandedState, ); }` → `{}` (BlockStatement, NoCoverage)
- line 89, in saveGlobalPrefs: `'category-expanded-state'` → `""` (StringLiteral, NoCoverage)
- line 90, in saveGlobalPrefs: `''` → `"Stryker was here!"` (StringLiteral, NoCoverage)
- line 93, in saveGlobalPrefs: `prefs.documentDir !== undefined && (await fs.exists(prefs.documentDir))` → `false` (ConditionalExpression, Survived)
- line 93, in saveGlobalPrefs: `prefs.documentDir !== undefined && (await fs.exists(prefs.documentDir))` → `true` (ConditionalExpression, Survived)
- line 93, in saveGlobalPrefs: `{ await asyncStorage.setItem('document-dir', prefs.documentDir); }` → `{}` (BlockStatement, NoCoverage)
- line 94, in saveGlobalPrefs: `'document-dir'` → `""` (StringLiteral, NoCoverage)
- line 96, in saveGlobalPrefs: `prefs.floatingSidebar !== undefined` → `true` (ConditionalExpression, Survived)
- line 96, in saveGlobalPrefs: `prefs.floatingSidebar !== undefined` → `false` (ConditionalExpression, Survived)
- line 96, in saveGlobalPrefs: `prefs.floatingSidebar !== undefined` → `prefs.floatingSidebar === undefined` (EqualityOperator, Survived)
- line 96, in saveGlobalPrefs: `{ await asyncStorage.setItem('floating-sidebar', '' + prefs.floatingSidebar); }` → `{}` (BlockStatement, NoCoverage)
- line 97, in saveGlobalPrefs: `'floating-sidebar'` → `""` (StringLiteral, NoCoverage)
- line 97, in saveGlobalPrefs: `''` → `"Stryker was here!"` (StringLiteral, NoCoverage)
- line 99, in saveGlobalPrefs: `prefs.language !== undefined` → `true` (ConditionalExpression, Survived)
- line 103, in saveGlobalPrefs: `prefs.theme !== undefined` → `false` (ConditionalExpression, Survived)
- line 103, in saveGlobalPrefs: `prefs.theme !== undefined` → `true` (ConditionalExpression, Survived)
- line 103, in saveGlobalPrefs: `prefs.theme !== undefined` → `prefs.theme === undefined` (EqualityOperator, Survived)
- line 103, in saveGlobalPrefs: `{ await asyncStorage.setItem('theme', prefs.theme); }` → `{}` (BlockStatement, NoCoverage)
- line 104, in saveGlobalPrefs: `'theme'` → `""` (StringLiteral, NoCoverage)
- line 106, in saveGlobalPrefs: `prefs.preferredDarkTheme !== undefined` → `true` (ConditionalExpression, Survived)
- line 106, in saveGlobalPrefs: `prefs.preferredDarkTheme !== undefined` → `false` (ConditionalExpression, Survived)
- line 106, in saveGlobalPrefs: `prefs.preferredDarkTheme !== undefined` → `prefs.preferredDarkTheme === undefined` (EqualityOperator, Survived)
- line 106, in saveGlobalPrefs: `{ await asyncStorage.setItem( 'preferred-dark-theme', prefs.preferredDarkTheme, ); }` → `{}` (BlockStatement, NoCoverage)
- line 108, in saveGlobalPrefs: `'preferred-dark-theme'` → `""` (StringLiteral, NoCoverage)
- line 112, in saveGlobalPrefs: `prefs.installedCustomLightTheme !== undefined` → `false` (ConditionalExpression, Survived)
- line 112, in saveGlobalPrefs: `prefs.installedCustomLightTheme !== undefined` → `true` (ConditionalExpression, Survived)
- line 112, in saveGlobalPrefs: `prefs.installedCustomLightTheme !== undefined` → `prefs.installedCustomLightTheme === undefined` (EqualityOperator, Survived)
- line 112, in saveGlobalPrefs: `{ await asyncStorage.setItem( 'installed-custom-theme', prefs.installedCustomLightTheme, ); }` → `{}` (BlockStatement, NoCoverage)
- line 114, in saveGlobalPrefs: `'installed-custom-theme'` → `""` (StringLiteral, NoCoverage)
- line 118, in saveGlobalPrefs: `prefs.installedCustomDarkTheme !== undefined` → `true` (ConditionalExpression, Survived)
- line 118, in saveGlobalPrefs: `prefs.installedCustomDarkTheme !== undefined` → `false` (ConditionalExpression, Survived)
- line 118, in saveGlobalPrefs: `prefs.installedCustomDarkTheme !== undefined` → `prefs.installedCustomDarkTheme === undefined` (EqualityOperator, Survived)
- line 118, in saveGlobalPrefs: `{ await asyncStorage.setItem( 'installed-custom-dark-theme', prefs.installedCustomDarkTheme, ); }` → `{}` (BlockStatement, NoCoverage)
- line 120, in saveGlobalPrefs: `'installed-custom-dark-theme'` → `""` (StringLiteral, NoCoverage)
- line 124, in saveGlobalPrefs: `prefs.customCssOverride !== undefined` → `true` (ConditionalExpression, Survived)
- line 124, in saveGlobalPrefs: `prefs.customCssOverride !== undefined` → `false` (ConditionalExpression, Survived)
- line 124, in saveGlobalPrefs: `prefs.customCssOverride !== undefined` → `prefs.customCssOverride === undefined` (EqualityOperator, Survived)
- line 124, in saveGlobalPrefs: `{ await asyncStorage.setItem('custom-css-override', prefs.customCssOverride); }` → `{}` (BlockStatement, NoCoverage)
- line 125, in saveGlobalPrefs: `'custom-css-override'` → `""` (StringLiteral, NoCoverage)
- line 127, in saveGlobalPrefs: `prefs.serverSelfSignedCert !== undefined` → `false` (ConditionalExpression, Survived)
- line 127, in saveGlobalPrefs: `prefs.serverSelfSignedCert !== undefined` → `true` (ConditionalExpression, Survived)
- line 127, in saveGlobalPrefs: `prefs.serverSelfSignedCert !== undefined` → `prefs.serverSelfSignedCert === undefined` (EqualityOperator, Survived)
- line 127, in saveGlobalPrefs: `{ await asyncStorage.setItem( 'server-self-signed-cert', prefs.serverSelfSignedCert, ); }` → `{}` (BlockStatement, NoCoverage)
- line 129, in saveGlobalPrefs: `'server-self-signed-cert'` → `""` (StringLiteral, NoCoverage)
- line 133, in saveGlobalPrefs: `prefs.syncServerConfig !== undefined` → `true` (ConditionalExpression, Survived)
- line 133, in saveGlobalPrefs: `prefs.syncServerConfig !== undefined` → `false` (ConditionalExpression, Survived)
- line 133, in saveGlobalPrefs: `prefs.syncServerConfig !== undefined` → `prefs.syncServerConfig === undefined` (EqualityOperator, Survived)
- line 133, in saveGlobalPrefs: `{ await asyncStorage.setItem('syncServerConfig', prefs.syncServerConfig); }` → `{}` (BlockStatement, NoCoverage)
- line 134, in saveGlobalPrefs: `'syncServerConfig'` → `""` (StringLiteral, NoCoverage)
- line 136, in saveGlobalPrefs: `prefs.notifyWhenUpdateIsAvailable !== undefined` → `true` (ConditionalExpression, Survived)
- line 136, in saveGlobalPrefs: `prefs.notifyWhenUpdateIsAvailable !== undefined` → `false` (ConditionalExpression, Survived)
- line 136, in saveGlobalPrefs: `prefs.notifyWhenUpdateIsAvailable !== undefined` → `prefs.notifyWhenUpdateIsAvailable === undefined` (EqualityOperator, Survived)
- line 136, in saveGlobalPrefs: `{ await asyncStorage.setItem( 'notifyWhenUpdateIsAvailable', prefs.notifyWhenUpdateIsAvailable, ); }` → `{}` (BlockStatement, NoCoverage)
- line 138, in saveGlobalPrefs: `'notifyWhenUpdateIsAvailable'` → `""` (StringLiteral, NoCoverage)
- line 142, in saveGlobalPrefs: `prefs.lastSeenNewsDate !== undefined` → `true` (ConditionalExpression, Survived)
- line 142, in saveGlobalPrefs: `prefs.lastSeenNewsDate !== undefined` → `false` (ConditionalExpression, Survived)
- line 142, in saveGlobalPrefs: `prefs.lastSeenNewsDate !== undefined` → `prefs.lastSeenNewsDate === undefined` (EqualityOperator, Survived)
- line 142, in saveGlobalPrefs: `{ await asyncStorage.setItem('lastSeenNewsDate', prefs.lastSeenNewsDate); }` → `{}` (BlockStatement, NoCoverage)
- line 143, in saveGlobalPrefs: `'lastSeenNewsDate'` → `""` (StringLiteral, NoCoverage)
- line 145, in saveGlobalPrefs: `prefs.showNewsFeed !== undefined` → `true` (ConditionalExpression, Survived)
- line 145, in saveGlobalPrefs: `prefs.showNewsFeed !== undefined` → `false` (ConditionalExpression, Survived)
- line 145, in saveGlobalPrefs: `prefs.showNewsFeed !== undefined` → `prefs.showNewsFeed === undefined` (EqualityOperator, Survived)
- line 145, in saveGlobalPrefs: `{ await asyncStorage.setItem('showNewsFeed', prefs.showNewsFeed); }` → `{}` (BlockStatement, NoCoverage)
- line 146, in saveGlobalPrefs: `'showNewsFeed'` → `""` (StringLiteral, NoCoverage)
- line 148, in saveGlobalPrefs: `'ok'` → `""` (StringLiteral, Survived)

## What to do

1. Read `src/server/preferences/app.ts` and the tests that cover it.
2. Write tests that fail when any one of the mutants above is put in the code, and pass on the code as it is now.
   Test the exact boundary or value each mutant changes, through the code's inputs and outputs: what it returns,
   throws or changes.
3. If no input can tell a mutant from the code (it changes how the code is written, not what it does), leave it: say
   so in your summary. It is possibly harmless, and a person decides.
4. Run the tests with `ENV=node corepack yarn vitest --run` and make sure they all pass.

## Rules

Code checks these after you finish; breaking one fails the task.

- Change test files only (`*.test.*`, `*.spec.*`, or files under `test/`, `tests/` or `__tests__/`). Never change
  `src/server/preferences/app.ts`, another source file, a config file, `package.json` or a lockfile.
- At most 300 test lines changed in total (added plus deleted).
- Each mutant above must be caught by one of the tests you add or change, unless no input can tell it apart.
- Test behaviour, not how the code is written: never spy on, stub or replace a built-in (`isNaN`, `Math`, `Date`,
  `JSON`, `RegExp.prototype`, `String.prototype`, `globalThis`, ...) to catch a mutant. Such a test locks in the call
  it watches and fails when the code is rightly rewritten; the Prover rejects it.
- You may set a value that `src/server/preferences/app.ts` itself reads as its own test override (like Actual's `global.currentWeek`), but
  never a global that switches the code's mode (`IS_TESTING`, `isPlaywright`, `NODE_ENV`, `ENV`), however you reach
  it. A mutant only such a switch reaches is left for a person: say so in your summary, and what it would do in the
  real app.
- Your tests must pass 5 runs in a row: no timing, randomness, network or shared state.
- The whole suite must still pass.
- No `Stryker disable` comments, no skipped tests, no `.only`.
- Don't commit and don't push: leave your changes in the work folder.

Finish with a short summary: the test files you changed, and which mutant each new test catches.
