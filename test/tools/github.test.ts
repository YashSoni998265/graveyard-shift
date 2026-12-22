import { describe, expect, it } from 'vitest';
import { GhError, GitHubRepo, type OpenPullRequest, checkWhyOf, filesTouchedByPeople, isCrewPullRequest, openPullRequests, repoSlug } from '../../src/tools/github.ts';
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

describe('GitHubRepo', () => {
  /** A gh that answers by the command's words, and records every call. */
  function gh(answers: Record<string, ProcessResult>): { run: (command: readonly string[], options: RunProcessOptions) => Promise<ProcessResult>; seen: { command: string; env: NodeJS.ProcessEnv }[] } {
    const seen: { command: string; env: NodeJS.ProcessEnv }[] = [];
    return {
      seen,
      run: (command, options) => {
        const words = command.join(' ');
        seen.push({ command: words, env: options.env ?? {} });
        const key = Object.keys(answers).find((prefix) => words.startsWith(prefix));
        return Promise.resolve(key === undefined ? result(1, 'gh: unexpected call') : (answers[key] ?? result(1, '')));
      },
    };
  }

  it('finds and opens a pull request, signing in with GH_TOKEN only when given one', async () => {
    const fake = gh({
      'gh pr list --repo o/n --head graveyard/x --base master --state open': result(0, JSON.stringify([{ number: 7, url: 'https://github.com/o/n/pull/7', headRefOid: 'abc' }])),
      'gh pr create': result(0, 'https://github.com/o/n/pull/7\n'),
    });
    const repo = new GitHubRepo('github.com/o/n', { run: fake.run, env: { GH_TOKEN: 'ghp_fake' }, cwd: '/w' });
    const opened = await repo.createPullRequest({ head: 'graveyard/x', base: 'master', title: 'T', bodyFile: '/w/body.md' });
    expect(opened).toEqual({ number: 7, url: 'https://github.com/o/n/pull/7', headSha: 'abc' });
    expect(fake.seen[0]?.command).toBe('gh pr create --repo o/n --head graveyard/x --base master --title T --body-file /w/body.md');
    expect(fake.seen[0]?.env).toMatchObject({ GH_TOKEN: 'ghp_fake', GH_PROMPT_DISABLED: '1' });
    expect(Object.keys(fake.seen[0]?.env ?? {}).filter((name) => /SONAR|ANTHROPIC|GITHUB_TOKEN/.test(name))).toEqual([]);

    const none = new GitHubRepo('github.com/o/n', { run: gh({ 'gh pr list': result(0, '[]') }).run });
    expect(await none.findOpenPullRequest('graveyard/x', 'master')).toBeUndefined();
  });

  it('reads the checks on a commit, the newest run of each name, and commit statuses alike', async () => {
    const fake = gh({
      'gh api repos/o/n/commits/abc/check-runs': result(
        0,
        JSON.stringify({
          check_runs: [
            { id: 1, name: 'Tests, mutants and SonarQube Cloud', status: 'completed', conclusion: 'failure', html_url: 'u1', output: { title: null, summary: 'old run' } },
            { id: 2, name: 'Tests, mutants and SonarQube Cloud', status: 'completed', conclusion: 'success', html_url: 'u2', output: null },
            { id: 3, name: 'SonarCloud Code Analysis', status: 'in_progress', conclusion: null, output: { title: 'Quality Gate   passed', summary: 'x' } },
          ],
        }),
      ),
      'gh api repos/o/n/commits/abc/status': result(0, JSON.stringify({ statuses: [{ id: 9, context: 'ci/legacy', state: 'error', description: 'boom', target_url: null }, { id: 8, context: 'ci/other', state: 'pending' }] })),
    });
    const checks = await new GitHubRepo('github.com/o/n', { run: fake.run }).commitChecks('abc');
    // Newest first.
    expect(checks).toEqual([
      { name: 'SonarCloud Code Analysis', status: 'in_progress', conclusion: null, id: 3, summary: 'Quality Gate passed' },
      { name: 'Tests, mutants and SonarQube Cloud', status: 'completed', conclusion: 'success', id: 2, url: 'u2' },
      { name: 'ci/legacy', status: 'completed', conclusion: 'failure', summary: 'boom' },
      { name: 'ci/other', status: 'pending', conclusion: null },
    ]);
  });

  it("says why a failed check failed in its own words: its annotation, never the runner's exit-code line (Run 3's #15)", async () => {
    // GitHub's annotations of the check that failed on #15 in actual, at 32156d1.
    const annotations = [
      { annotation_level: 'failure', message: 'Process completed with exit code 1.' },
      { annotation_level: 'failure', message: 'Stryker did not finish on the changed lines (time limit 10 minutes, or an error); see its step.' },
      { annotation_level: 'failure', message: 'Process completed with exit code 1.' },
    ];
    const fake = gh({
      'gh api repos/o/n/commits/32156d1/check-runs?per_page=100': result(
        0,
        JSON.stringify({
          check_runs: [
            { id: 157254587690, name: 'Tests, mutants and SonarQube Cloud', status: 'completed', conclusion: 'failure', output: { title: null, summary: null } },
            { id: 157260233818, name: 'SonarCloud Code Analysis', status: 'completed', conclusion: 'success', output: { title: 'Quality Gate passed' } },
          ],
        }),
      ),
      'gh api repos/o/n/commits/32156d1/status': result(0, JSON.stringify({ statuses: [] })),
      'gh api repos/o/n/check-runs/157254587690/annotations?per_page=50': result(0, JSON.stringify(annotations)),
    });
    const repo = new GitHubRepo('github.com/o/n', { run: fake.run });
    expect(await repo.failedCheckWhy('32156d1', 'Tests, mutants and SonarQube Cloud')).toBe('Stryker did not finish on the changed lines (time limit 10 minutes, or an error); see its step.');
    expect(await repo.failedCheckWhy('32156d1', 'SonarCloud Code Analysis')).toBeUndefined();
    expect(checkWhyOf([{ level: 'failure', message: 'Process completed with exit code 2.' }])).toBe('Process completed with exit code 2.');
    expect(checkWhyOf([], 'Quality Gate failed')).toBe('Quality Gate failed');
  });

  it('takes a label off a pull request', async () => {
    const fake = gh({ 'gh pr edit 14 --repo o/n --remove-label graveyard:ready': result(0, '') });
    await new GitHubRepo('github.com/o/n', { run: fake.run }).removeLabel(14, 'graveyard:ready');
    expect(fake.seen.at(-1)?.command).toBe('gh pr edit 14 --repo o/n --remove-label graveyard:ready');
  });

  it("reads the base branch's required checks, and none when GitHub has no protection or refuses", async () => {
    const path = 'gh api repos/o/n/branches/master/protection/required_status_checks';
    const required = gh({ [path]: result(0, JSON.stringify({ contexts: ['A', 'B'], checks: [{ context: 'B' }, { context: 'C' }] })) });
    expect(await new GitHubRepo('github.com/o/n', { run: required.run }).requiredChecks('master')).toEqual(['A', 'B', 'C']);
    const missing = gh({ [path]: result(1, 'gh: Branch not protected (HTTP 404)') });
    expect(await new GitHubRepo('github.com/o/n', { run: missing.run }).requiredChecks('master')).toBeUndefined();
    const forbidden = gh({ [path]: result(1, 'gh: Resource not accessible (HTTP 403)') });
    expect(await new GitHubRepo('github.com/o/n', { run: forbidden.run }).requiredChecks('master')).toBeUndefined();
    const broken = gh({ [path]: result(1, 'gh: Server Error (HTTP 500)') });
    await expect(new GitHubRepo('github.com/o/n', { run: broken.run }).requiredChecks('master')).rejects.toThrow('(exit 1: gh: Server Error (HTTP 500))');
  });

  it('checks, creates and adds labels', async () => {
    const fake = gh({
      'gh api repos/o/n/labels/graveyard%3Aready': result(1, 'gh: Not Found (HTTP 404)'),
      'gh label create graveyard:ready --repo o/n --color 2ea043': result(0, ''),
      'gh pr view 7 --repo o/n --json labels': result(0, JSON.stringify({ labels: [{ name: 'bug' }] })),
      'gh pr edit 7 --repo o/n --add-label graveyard:ready': result(0, ''),
    });
    const repo = new GitHubRepo('github.com/o/n', { run: fake.run });
    expect(await repo.labelExists('graveyard:ready')).toBe(false);
    await repo.createLabel('graveyard:ready', '2ea043', 'ready');
    expect(await repo.pullRequestLabels(7)).toEqual(['bug']);
    await repo.addLabel(7, 'graveyard:ready');
    expect(fake.seen.map((call) => call.command.split(' ').slice(0, 3).join(' '))).toEqual(['gh api repos/o/n/labels/graveyard%3Aready', 'gh label create', 'gh pr view', 'gh pr edit']);
    const there = gh({ 'gh api repos/o/n/labels/': result(0, '{}') });
    expect(await new GitHubRepo('github.com/o/n', { run: there.run }).labelExists('graveyard:ready')).toBe(true);
  });

  it('says when gh is signed out, timed out or printed something else', async () => {
    const out = gh({ 'gh auth status': result(1, 'You are not logged into any GitHub hosts. To log in, run: gh auth login') });
    expect(await new GitHubRepo('github.com/o/n', { run: out.run }).authStatus()).toEqual({
      ok: false,
      detail: 'gh auth status failed (exit 1: You are not logged into any GitHub hosts. To log in, run: gh auth login)',
    });
    expect(await new GitHubRepo('github.com/o/n', { run: gh({ 'gh auth status': result(0, '') }).run }).authStatus()).toEqual({ ok: true, detail: 'signed in' });
    const slow = new GitHubRepo('github.com/o/n', { run: gh({ 'gh pr view': result(0, '', true) }).run });
    await expect(slow.pullRequestLabels(7)).rejects.toThrow(GhError);
    await expect(new GitHubRepo('github.com/o/n', { run: gh({ 'gh pr view': result(0, 'nope') }).run }).pullRequestLabels(7)).rejects.toThrow('it did not print JSON');
    await expect(new GitHubRepo('github.com/o/n', { run: gh({ 'gh pr view': result(0, '{}') }).run }).pullRequestLabels(7)).rejects.toThrow('unexpected answer');
    await expect(new GitHubRepo('github.com/o/n', { run: gh({ 'gh pr list': result(0, '[]') }).run }).createPullRequest({ head: 'h', base: 'b', title: 't', bodyFile: 'f' })).rejects.toThrow(
      'gh pr create --head h failed (exit 1: gh: unexpected call)',
    );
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
