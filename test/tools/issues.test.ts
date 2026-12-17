import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type SonarIssue,
  issueFile,
  issueRange,
  issuesByFile,
  parseIssues,
  rangesForIssues,
  readIssuesFile,
} from '../../src/tools/issues.ts';

const PRACTICE_ISSUES = join(import.meta.dirname, '..', '..', 'practice', 'issues.json');

function issue(fields: Partial<SonarIssue> & Pick<SonarIssue, 'key'>): SonarIssue {
  return { rule: 'typescript:S1', component: 'p:src/a.ts', message: 'm', impacts: [], ...fields };
}

describe('practice/issues.json', () => {
  it('is a valid SonarQube issues response for the practice functions', () => {
    const issues = readIssuesFile(PRACTICE_ISSUES);
    expect(issues.map((one) => [one.key, issueFile(one), one.rule])).toEqual([
      ['PRACTICE-0001', 'src/pricing.ts', 'typescript:S3257'],
      ['PRACTICE-0002', 'src/pricing.ts', 'typescript:S6660'],
      ['PRACTICE-0003', 'src/pricing.ts', 'typescript:S3358'],
      ['PRACTICE-0004', 'src/text.ts', 'typescript:S3512'],
      ['PRACTICE-0005', 'src/text.ts', 'typescript:S1128'],
    ]);
    for (const one of issues) {
      expect(one.textRange, one.key).toBeDefined();
      expect(one.impacts.map((impact) => impact.softwareQuality), one.key).toEqual(['MAINTAINABILITY']);
    }
  });

  it('gives the Breaker its line ranges per file', () => {
    const byFile = issuesByFile(readIssuesFile(PRACTICE_ISSUES));
    expect([...byFile.keys()]).toEqual(['src/pricing.ts', 'src/text.ts']);
    expect(rangesForIssues(byFile.get('src/pricing.ts') ?? []).ranges).toEqual([
      { startLine: 11, endLine: 11 },
      { startLine: 23, endLine: 27 },
      { startLine: 33, endLine: 33 },
    ]);
    expect(rangesForIssues(byFile.get('src/text.ts') ?? []).ranges).toEqual([
      { startLine: 3, endLine: 3 },
      { startLine: 7, endLine: 7 },
    ]);
  });
});

describe('issueRange and rangesForIssues', () => {
  it('uses the text range, else the line, else nothing', () => {
    expect(issueRange(issue({ key: 'a', line: 4, textRange: { startLine: 4, endLine: 6, startOffset: 0, endOffset: 1 } }))).toEqual({
      startLine: 4,
      endLine: 6,
    });
    expect(issueRange(issue({ key: 'b', line: 9 }))).toEqual({ startLine: 9, endLine: 9 });
    expect(issueRange(issue({ key: 'c' }))).toBeUndefined();
  });

  it('lists file-level issues apart and merges the rest', () => {
    const result = rangesForIssues([issue({ key: 'a', line: 5 }), issue({ key: 'b' }), issue({ key: 'c', line: 6 })]);
    expect(result).toEqual({ ranges: [{ startLine: 5, endLine: 6 }], fileLevel: ['b'] });
  });
});

describe('parseIssues and issueFile', () => {
  it('names every problem in a response that is not one', () => {
    expect(() => parseIssues({ issues: [{ key: 'x' }] }, 'saved.json')).toThrow(/saved\.json is not a SonarQube issues response/);
    expect(() => parseIssues([], 'saved.json')).toThrow(/\(top level\)/);
    expect(() =>
      parseIssues({ issues: [{ ...issue({ key: 'x' }), textRange: { startLine: 5, endLine: 4, startOffset: 0, endOffset: 0 } }] }),
    ).toThrow(/endLine/);
  });

  it('refuses an issue on the project rather than a file', () => {
    expect(() => issueFile(issue({ key: 'x', component: 'project' }))).toThrow(/on the project/);
    expect(() => issueFile(issue({ key: 'x', component: 'project:' }))).toThrow(/on the project/);
  });
});
