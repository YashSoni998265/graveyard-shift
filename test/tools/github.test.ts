import { describe, expect, it } from 'vitest';
import { type OpenPullRequest, filesTouchedByPeople, isCrewPullRequest, openPullRequests, repoSlug } from '../../src/tools/github.ts';
import type { ProcessResult, RunProcessOptions } from '../../src/tools/process.ts';

function result(exitCode: number, stdout: string, timedOut = false): ProcessResult {
  return { command: ['gh'], exitCode, signal: null, timedOut, durationMs: 1, output: stdout, stdout };
}

describe('repoSlug', () => {
  it('turns github.com/OWNER/NAME into OWNER/NAME', () => {
    expect(repoSlug('github.com/YashSoni998265/cron-parser')).toBe('YashSoni998265/cron-parser');
    expect(() => repoSlug('gitlab.com/a/b')).toThrow('does not look like github.com/OWNER/NAME');
  });
});

describe('openPullRequests', () => {
  it('lists open pull requests with their files through gh, with no secrets in its environment', async () => {
    const seen: { command: readonly string[]; options: RunProcessOptions }[] = [];
    const prs = await openPullRequests('github.com/o/n', (command, options) => {
      seen.push({ command, options });
      return Promise.resolve(
        result(
          0,
          JSON.stringify([
            { number: 3, author: { login: 'alice' }, headRefName: 'feature', files: [{ path: 'src/a.ts' }] },
            { number: 4, author: null, headRefName: 'graveyard/n-src-b', files: null },
          ]),
        ),
      );
    });
    expect(prs).toEqual([
      { number: 3, author: 'alice', branch: 'feature', files: ['src/a.ts'] },
      { number: 4, author: '(unknown)', branch: 'graveyard/n-src-b', files: [] },
    ]);
    expect(seen[0]?.command).toEqual(['gh', 'pr', 'list', '--repo', 'o/n', '--state', 'open', '--limit', '200', '--json', 'number,author,headRefName,files']);
    const env = seen[0]?.options.env ?? {};
    expect(Object.keys(env).filter((name) => /TOKEN|KEY|SECRET/.test(name))).toEqual([]);
  });

  it('says why gh failed or printed something else', async () => {
    await expect(openPullRequests('github.com/o/n', () => Promise.resolve(result(1, 'x\nHTTP 404: Not Found')))).rejects.toThrow(
      'gh pr list --repo o/n failed (exit 1): HTTP 404: Not Found',
    );
    await expect(openPullRequests('github.com/o/n', () => Promise.resolve(result(0, '', true)))).rejects.toThrow('failed (timed out)');
    await expect(openPullRequests('github.com/o/n', () => Promise.resolve(result(0, 'nope')))).rejects.toThrow('did not print JSON');
    await expect(openPullRequests('github.com/o/n', () => Promise.resolve(result(0, '[{"number":"x"}]')))).rejects.toThrow('printed an unexpected list');
  });
});

describe('filesTouchedByPeople', () => {
  it("maps each file to the people's pull requests that touch it, leaving out the crew's", () => {
    const prs: OpenPullRequest[] = [
      { number: 1, author: 'alice', branch: 'fix-a', files: ['src/a.ts', 'src/b.ts'] },
      { number: 2, author: 'bob', branch: 'docs', files: ['src/a.ts'] },
      { number: 3, author: 'crew', branch: 'graveyard/n-src-c', files: ['src/c.ts'] },
    ];
    const touched = filesTouchedByPeople(prs);
    expect([...touched.keys()]).toEqual(['src/a.ts', 'src/b.ts']);
    expect(touched.get('src/a.ts')?.map((pr) => pr.number)).toEqual([1, 2]);
    expect(isCrewPullRequest({ branch: 'graveyard/x' })).toBe(true);
    expect(isCrewPullRequest({ branch: 'graveyardx' })).toBe(false);
  });
});
