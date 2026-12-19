// A pull request claims only what its fix changed (Run 1's #5 claimed 13 issues but never touched line 519).
import { describe, expect, it } from 'vitest';
import { changedOldLines, checkClaims } from '../../src/guards/claims.ts';
import { prTitle, renderPrBody } from '../../src/roles/gatekeeper.ts';
import type { SonarIssue } from '../../src/tools/issues.ts';

function issue(key: string, line: number | undefined, rule = 'typescript:S7773'): SonarIssue {
  return {
    key,
    rule,
    component: 'o_cron-parser:src/CronExpressionParser.ts',
    message: 'Prefer `Number.isNaN` over `isNaN`.',
    ...(line === undefined ? {} : { line }),
    impacts: [{ softwareQuality: 'MAINTAINABILITY', severity: 'LOW' }],
  };
}

/** `git diff --unified=0` of a fix that replaced line 536 and inserted a line after 580. */
const DIFF = [
  'diff --git a/src/CronExpressionParser.ts b/src/CronExpressionParser.ts',
  '--- a/src/CronExpressionParser.ts',
  '+++ b/src/CronExpressionParser.ts',
  '@@ -536 +536 @@ export class CronExpressionParser {',
  '-    if (!(!isNaN(repeatInterval) && repeatInterval > 0)) {',
  '+    if (!(!Number.isNaN(repeatInterval) && repeatInterval > 0)) {',
  '@@ -580,0 +581 @@',
  '+      const n = +val;',
  '',
].join('\n');

describe('what a pull request claims', () => {
  it('reads the old lines a diff replaced; a pure insertion replaces none', () => {
    expect(changedOldLines(DIFF)).toEqual([{ startLine: 536, endLine: 536 }]);
    expect(changedOldLines('@@ -10,3 +10,2 @@\n@@ -20,0 +21,4 @@\n')).toEqual([{ startLine: 10, endLine: 12 }]);
  });

  it('claims only the issues whose lines the fix changed, and says why the others are not fixed', () => {
    const claims = checkClaims([issue('K519a', 519), issue('K536', 536), issue('K580', 580), issue('Kfile', undefined, 'typescript:S1')], DIFF);
    expect(claims.fixed.map((item) => item.key)).toEqual(['K536', 'Kfile']);
    expect(claims.notFixed.map(({ issue: item, reason }) => [item.key, reason])).toEqual([
      ['K519a', 'the fix did not change line 519'],
      ['K580', 'the fix did not change line 580'],
    ]);
  });

  it('lists the issues it did not fix under "Not fixed", out of the title\'s count', () => {
    const { fixed, notFixed } = checkClaims([issue('K519a', 519), issue('K536', 536)], DIFF);
    const body = renderPrBody({ repoPath: 'src/CronExpressionParser.ts', issues: fixed, notFixed, proof: { ranges: [{ startLine: 536, endLine: 536 }], before: { caught: 3, total: 3 }, tests: [] }, commits: [] });
    expect(body).toContain('Graveyard Shift fixes 1 SonarQube issue in `src/CronExpressionParser.ts`');
    expect(body).toContain('### Not fixed\n\nPlanned tonight, but the fix did not change their lines, so this pull request does not claim them:\n\n- `K519a` typescript:S7773, line 519: Prefer `Number.isNaN` over `isNaN`. (the fix did not change line 519)');
    expect(body.indexOf('`K536`')).toBeLessThan(body.indexOf('### Not fixed'));
    expect(prTitle('src/CronExpressionParser.ts', fixed.length)).toBe('Graveyard Shift: fix 1 SonarQube issue in src/CronExpressionParser.ts');
    expect(renderPrBody({ repoPath: 'x.ts', issues: fixed, proof: { ranges: [], before: { caught: 0, total: 0 }, tests: [] }, commits: [] })).not.toContain('Not fixed');
  });
});
