// `npm run onboard`: against local git repos standing in for the upstream repo and its fork, with gh faked. A real run
// forks, writes targets/<name>.yml, pushes the CI branch to the fork and opens its pull request; running it again reuses
// all of that; a dry run writes only into its temp folder.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CI_BRANCH, manualSteps, onboardMain, parseRepoArg, upstreamWorkflows } from '../src/onboard.ts';
import { parseConfig } from '../src/config.ts';
import type { RunProcessOptions, ProcessResult } from '../src/tools/process.ts';

let root: string;
let upstreamDir: string;
let forkDir: string;
let counter = 0;

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-onboard-test-'));
  upstreamDir = join(root, 'upstream', 'lib');
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ packageManager: 'pnpm@12.6.0', scripts: { test: 'vitest --run' }, devDependencies: { vitest: '5.0.1' } }),
    'pnpm-lock.yaml': 'lockfileVersion: 9\n',
    'src/index.ts': 'export const one = 1;\n',
    '.nvmrc': '24.21.0\n',
    '.github/workflows/ci.yml': 'name: CI\n',
    '.github/workflows/release.yml': 'name: Release\n',
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(upstreamDir, path)), { recursive: true });
    writeFileSync(join(upstreamDir, path), content);
  }
  sh(upstreamDir, 'init', '-q', '-b', 'main');
  sh(upstreamDir, 'add', '-A');
  sh(upstreamDir, 'commit', '-q', '-m', 'upstream');
  forkDir = join(root, 'fork', 'lib.git');
  mkdirSync(dirname(forkDir), { recursive: true });
  sh(root, 'clone', '-q', '--bare', upstreamDir, forkDir);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

interface FakeGh {
  readonly calls: string[][];
  readonly prs: { number: number; url: string; headRefOid: string }[];
  login?: string;
  view?: object;
}

function result(command: readonly string[], exitCode: number, stdout: string): ProcessResult {
  return { command, exitCode, signal: null, timedOut: false, durationMs: 1, output: stdout, stdout };
}

function fakeGh(state: FakeGh): (command: readonly string[], options: RunProcessOptions) => Promise<ProcessResult> {
  return (command) => {
    const args = command.slice(1);
    state.calls.push([...args]);
    const [first, second] = args;
    if (first === 'api' && second === 'user') return Promise.resolve(state.login === undefined ? result(command, 1, 'not logged in') : result(command, 0, `${state.login}\n`));
    if (first === 'repo' && second === 'fork') return Promise.resolve(result(command, 0, ''));
    if (first === 'repo' && second === 'view') {
      const view = state.view ?? { nameWithOwner: 'tester/lib', isFork: true, parent: { name: 'lib', owner: { login: 'up-owner' } } };
      return Promise.resolve(result(command, 0, JSON.stringify(view)));
    }
    if (first === 'pr' && second === 'list') return Promise.resolve(result(command, 0, JSON.stringify(state.prs)));
    if (first === 'pr' && second === 'create') {
      state.prs.push({ number: 7, url: 'https://github.com/tester/lib/pull/7', headRefOid: 'abc1234' });
      return Promise.resolve(result(command, 0, 'https://github.com/tester/lib/pull/7\n'));
    }
    return Promise.resolve(result(command, 1, `unexpected gh ${args.join(' ')}`));
  };
}

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  readonly temps: string[];
}

async function onboard(argv: string[], gh: FakeGh, targetsDir: string, cloneUrl?: (slug: string) => string): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const temps: string[] = [];
  const code = await onboardMain(argv, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    gh: fakeGh(gh),
    cloneUrl: cloneUrl ?? ((slug) => (slug === 'up-owner/lib' ? upstreamDir : forkDir)),
    targetsDir,
    tempDir: () => {
      counter += 1;
      const dir = join(root, `temp-${String(counter)}`);
      mkdirSync(dir);
      temps.push(dir);
      return dir;
    },
    sleep: () => Promise.resolve(),
    now: () => new Date('2026-12-20T10:00:00Z'),
  });
  return { code, out: out.join('\n'), err: err.join('\n'), temps };
}

function freshTargets(): string {
  counter += 1;
  return join(root, `targets-${String(counter)}`);
}

describe('npm run onboard (a real run)', () => {
  let targets: string;
  const gh: FakeGh = { calls: [], prs: [], login: 'tester' };

  beforeAll(() => {
    targets = freshTargets();
  });

  it('forks, writes the settings, pushes the CI branch to the fork, opens its pull request and lists the manual steps', async () => {
    const run = await onboard(['https://github.com/up-owner/lib.git'], gh, targets);
    expect(run.err).toBe('');
    expect(run.code).toBe(0);
    expect(gh.calls).toContainEqual(['repo', 'fork', 'up-owner/lib', '--clone=false', '--default-branch-only']);
    const create = gh.calls.find((call) => call[0] === 'pr' && call[1] === 'create') ?? [];
    expect(create).toEqual(expect.arrayContaining(['--repo', 'tester/lib', '--head', CI_BRANCH, '--base', 'main']));

    const config = parseConfig(readFileSync(join(targets, 'lib.yml'), 'utf8'));
    expect(config).toMatchObject({
      repo: 'github.com/tester/lib',
      install_command: 'npx --yes pnpm@12.6.0 install --frozen-lockfile',
      test_command: 'npx vitest run',
      base_branch: 'main',
      sonarqube_project: 'tester_lib',
      sonarqube_organization: 'tester',
      ci: { node_version: '24.21.0' },
    });
    // The fork has the branch with the workflow and the converter; its main is untouched.
    const files = sh(forkDir, 'ls-tree', '-r', '--name-only', CI_BRANCH).split('\n');
    expect(files).toEqual(expect.arrayContaining(['.github/workflows/graveyard-shift.yml', '.github/graveyard-shift/stryker-to-sonar.mts', 'src/index.ts']));
    expect(sh(forkDir, 'ls-tree', '-r', '--name-only', 'main')).not.toContain('graveyard-shift.yml');
    expect(sh(forkDir, 'show', `${CI_BRANCH}:.github/workflows/graveyard-shift.yml`)).toContain('-Dsonar.projectKey=tester_lib');

    expect(run.out).toContain('opened https://github.com/tester/lib/pull/7');
    expect(run.out).toContain('Enable GitHub Actions on the fork');
    expect(run.out).toContain('gh workflow disable ci.yml --repo tester/lib; gh workflow disable release.yml --repo tester/lib');
    expect(run.out).toContain('the project key must be tester_lib');
    expect(run.out).toContain('Automatic Analysis off');
    expect(run.out).toContain('gh secret set SONAR_TOKEN --repo tester/lib');
    expect(run.out).toContain('gh pr close 7 --repo tester/lib && gh pr reopen 7 --repo tester/lib');
    // A real run's clone is removed.
    expect(run.temps.every((dir) => !existsSync(dir))).toBe(true);
  });

  it('runs again without doing anything twice: the settings are kept and the pull request is found', async () => {
    const before = readFileSync(join(targets, 'lib.yml'), 'utf8');
    gh.calls.length = 0;
    const run = await onboard(['up-owner/lib'], gh, targets);
    expect(run.code).toBe(0);
    expect(run.out).toContain('kept');
    expect(run.out).toContain('the CI pull request is open already: https://github.com/tester/lib/pull/7');
    expect(gh.calls.some((call) => call[1] === 'create')).toBe(false);
    expect(readFileSync(join(targets, 'lib.yml'), 'utf8')).toBe(before);
  });

  it('opens the pull request for a branch an earlier run pushed', async () => {
    const again: FakeGh = { calls: [], prs: [], login: 'tester' };
    const run = await onboard(['github.com/up-owner/lib'], again, freshTargets());
    expect(run.code).toBe(0);
    expect(run.out).toContain(`${CI_BRANCH} is on tester/lib already: opening its pull request`);
    expect(again.calls.some((call) => call[1] === 'create')).toBe(true);
  });

  it('needs no fork when the repo is already yours', async () => {
    const own: FakeGh = { calls: [], prs: [], login: 'up-owner' };
    const run = await onboard(['up-owner/lib'], own, freshTargets(), () => forkDir);
    expect(run.code).toBe(0);
    expect(own.calls.some((call) => call[1] === 'fork')).toBe(false);
    expect(run.out).toContain('  | repo: github.com/up-owner/lib');
    expect(own.calls.find((call) => call[1] === 'create')).toEqual(expect.arrayContaining(['--repo', 'up-owner/lib']));
  });
});

describe('npm run onboard -- --dry-run', () => {
  it('forks nothing, pushes nothing, and writes only into its temp folder', async () => {
    const targets = freshTargets();
    const gh: FakeGh = { calls: [], prs: [], login: 'tester' };
    const run = await onboard(['up-owner/lib', '--dry-run'], gh, targets);
    expect(run.code).toBe(0);
    expect(gh.calls).toEqual([['api', 'user', '--jq', '.login']]);
    expect(existsSync(targets)).toBe(false);
    const [temp] = run.temps;
    expect(temp).toBeDefined();
    const written = readFileSync(join(temp ?? '', 'targets', 'lib.yml'), 'utf8');
    expect(parseConfig(written).repo).toBe('github.com/tester/lib');
    expect(existsSync(join(temp ?? '', 'lib', '.github', 'workflows', 'graveyard-shift.yml'))).toBe(true);
    expect(run.out).toContain('would fork up-owner/lib into tester\'s account');
    expect(run.out).toContain('would write targets/lib.yml');
    expect(run.out).toContain('  | repo: github.com/tester/lib');
    expect(run.out).toContain(`would open a pull request in tester/lib from ${CI_BRANCH} into main`);
    expect(run.out).toContain('After a real run, what only a person can do:');
    // The upstream repo itself is untouched.
    expect(sh(upstreamDir, 'branch', '--list')).not.toContain(CI_BRANCH);
  });

  it('works without gh signed in, with a placeholder for the fork\'s owner', async () => {
    const run = await onboard(['up-owner/lib', '--dry-run'], { calls: [], prs: [] }, freshTargets());
    expect(run.code).toBe(0);
    expect(run.out).toContain('  | repo: github.com/YOUR-GITHUB-LOGIN/lib');
  });

  it('takes the package folder the person names', async () => {
    const run = await onboard(['up-owner/lib', '--dry-run', '--package-path', 'nowhere'], { calls: [], prs: [], login: 'tester' }, freshTargets());
    expect(run.code).toBe(1);
    expect(run.err).toContain('--package-path nowhere has no package.json');
  });
});

describe('npm run onboard stops and says why', () => {
  it('on bad arguments', async () => {
    const gh: FakeGh = { calls: [], prs: [], login: 'tester' };
    expect((await onboard([], gh, freshTargets())).code).toBe(2);
    const bad = await onboard(['not a repo'], gh, freshTargets());
    expect(bad.code).toBe(2);
    expect(bad.err).toContain('"not a repo" is not a GitHub repo');
    expect((await onboard(['a/b', '--nope'], gh, freshTargets())).code).toBe(2);
    expect(gh.calls).toEqual([]);
  });

  it('when gh is not signed in for a real run', async () => {
    const run = await onboard(['up-owner/lib'], { calls: [], prs: [] }, freshTargets());
    expect(run.code).toBe(1);
    expect(run.err).toContain('gh is not signed in');
  });

  it('when a repo of that name is not a fork of the upstream repo', async () => {
    const gh: FakeGh = { calls: [], prs: [], login: 'tester', view: { nameWithOwner: 'tester/lib', isFork: false, parent: null } };
    const run = await onboard(['up-owner/lib'], gh, freshTargets());
    expect(run.code).toBe(1);
    expect(run.err).toContain('tester/lib exists but is not a fork of up-owner/lib');
  });

  it('when the fork cannot be cloned, after trying again', async () => {
    const run = await onboard(['up-owner/lib'], { calls: [], prs: [], login: 'tester' }, freshTargets(), () => join(root, 'missing'));
    expect(run.code).toBe(1);
    expect(run.err).toMatch(/git clone .*missing failed/);
  });

});

describe('upstreamWorkflows', () => {
  it('lists the workflows the repo brings along, without the crew\'s own', () => {
    const withCi = join(root, 'with-ci');
    sh(root, 'clone', '-q', upstreamDir, withCi);
    writeFileSync(join(withCi, '.github', 'workflows', 'graveyard-shift.yml'), 'x');
    writeFileSync(join(withCi, '.github', 'workflows', 'README.md'), 'x');
    expect(upstreamWorkflows(withCi)).toEqual(['ci.yml', 'release.yml']);
    expect(upstreamWorkflows(join(withCi, 'src'))).toEqual([]);
  });
});

describe('parseRepoArg and manualSteps', () => {
  it('reads the usual ways of naming a GitHub repo', () => {
    for (const arg of ['honojs/hono', 'github.com/honojs/hono', 'https://github.com/honojs/hono', 'https://github.com/honojs/hono.git', 'git@github.com:honojs/hono.git', 'honojs/hono/']) {
      expect(parseRepoArg(arg)).toEqual({ owner: 'honojs', name: 'hono' });
    }
    for (const arg of ['hono', 'a/b/c', 'a/..', 'a b/c', '']) expect(parseRepoArg(arg)).toBeUndefined();
  });

  it('numbers the steps, and leaves out the workflow step when the fork has none', () => {
    const config = parseConfig(readFileSync('targets/cron-parser.yml', 'utf8'));
    const steps = manualSteps({ fork: 'me/x', config, workflows: [], targetFile: 'targets/x.yml' });
    expect(steps[0]).toMatch(/^ {2}1\. Enable GitHub Actions/);
    expect(steps.join('\n')).not.toContain('gh workflow disable');
    expect(steps.join('\n')).toContain('gh pr close <number> --repo me/x');
    expect(steps.at(-1)).toBe('  6. Try it: npm run night -- --dry-run --config targets/x.yml');
  });
});
