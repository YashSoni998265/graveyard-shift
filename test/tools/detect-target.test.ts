// What onboard finds in a checkout: package manager and install, test runner and command, package folder, Node version,
// the notes for a person; and the settings file it writes from that, read back through the settings schema.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderTargetCi } from '../../src/tools/target-ci.ts';
import {
  DetectError,
  countSourceFiles,
  detectTarget,
  parsePackageManagerField,
  renderTargetFile,
  scriptEnv,
  sonarOrganization,
  sonarProjectKey,
  withoutTrailingSlashes,
  yamlScalar,
} from '../../src/tools/detect-target.ts';

let root: string;
let counter = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-detect-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A checkout with these files (objects are written as JSON). */
function checkout(files: Record<string, string | object>): string {
  counter += 1;
  const dir = join(root, `repo-${String(counter)}`);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}

describe('detectTarget', () => {
  it('finds a single-package npm repo with Jest, and the TZ its test script sets', () => {
    const dir = checkout({
      'package.json': { scripts: { test: 'cross-env TZ=UTC jest' }, devDependencies: { jest: '^30.0.0' } },
      'package-lock.json': '{}',
      'src/index.ts': 'export const a = 1;\n',
      'src/index.test.ts': 'test();\n',
      '.nvmrc': 'v22.18.0\n',
    });
    const found = detectTarget(dir);
    expect(found).toMatchObject({
      packageManager: 'npm',
      lockfile: 'package-lock.json',
      installCommand: 'npm ci',
      testRunner: 'jest',
      testCommand: 'npx jest',
      packagePath: '.',
      allowedPaths: ['src/'],
      env: { TZ: 'UTC' },
      node: { version: '22.18.0', file: '.nvmrc' },
      notes: [],
    });
    // npm ci empties node_modules first: nothing to keep between CI runs.
    expect(found.cache).toBeUndefined();
  });

  it('finds pnpm from packageManager, Vitest through Vite+, the Node of .tool-versions, and says what to check', () => {
    const dir = checkout({
      'package.json': {
        packageManager: 'pnpm@12.6.0+sha512.abc',
        scripts: { test: 'tsc -p tsconfig.spec.json && vp test --run' },
        devDependencies: { 'vite-plus': '1.0.0' },
      },
      'pnpm-lock.yaml': 'lockfileVersion: 9\n',
      'pnpm-workspace.yaml': "packages:\n  - '.'\n  - 'adapters/*'\n",
      'adapters/node/package.json': { name: 'node-adapter' },
      'adapters/node/src/index.ts': 'export {};\n',
      'src/a.ts': 'export {};\n',
      '.tool-versions': 'bun 1.2.19\nnodejs 24.21.0\n',
      'vitest.config.ts': "export default { test: { projects: [{ test: { name: 'main' } }, { test: { name: 'dom' } }] } };\n",
    });
    const found = detectTarget(dir);
    expect(found).toMatchObject({
      packageManager: 'pnpm',
      packageManagerVersion: '12.6.0',
      installCommand: 'npx --yes pnpm@12.6.0 install --frozen-lockfile',
      testRunner: 'vitest',
      testCommand: 'npx vitest run',
      packagePath: '.',
      node: { version: '24.21.0', file: '.tool-versions' },
      cache: { paths: ['node_modules'], key_files: ['pnpm-lock.yaml'] },
    });
    expect(found.notes).toEqual([
      'other packages with tests: adapters/node; choose one with --package-path',
      'its test script also runs more than the tests (`tsc -p tsconfig.spec.json && vp test --run`); the night runs only `npx vitest run`',
      'vitest.config.ts defines Vitest projects (main, dom): the test command runs them all; if some need another runtime, name the ones to run in vitest.projects (and add --config vitest.graveyard-shift.config.mts to test_command) and run it once by hand',
    ]);
  });

  it('picks the monorepo package with the most source when the root has none, and runs yarn 4 through corepack', () => {
    const dir = checkout({
      'package.json': { packageManager: 'yarn@4.1.0', workspaces: ['packages/*'], devDependencies: { vitest: '^5.0.0' } },
      'yarn.lock': '',
      'packages/small/package.json': { scripts: { test: 'vitest --run' } },
      'packages/small/src/a.ts': 'export {};\n',
      'packages/core/package.json': { scripts: { test: 'ENV=node vitest --run' }, devDependencies: { vitest: '^5.0.0' } },
      'packages/core/src/a.ts': 'export {};\n',
      'packages/core/src/deep/b.ts': 'export {};\n',
      'packages/core/src/deep/b.test.ts': 'test();\n',
      'packages/core/src/types.d.ts': 'export {};\n',
      'packages/docs/package.json': {},
    });
    const found = detectTarget(dir);
    expect(found).toMatchObject({
      packageManager: 'yarn',
      installCommand: 'corepack yarn install --immutable',
      testCommand: 'corepack yarn vitest run',
      packagePath: 'packages/core',
      env: { ENV: 'node' },
      cache: { paths: ['.yarn/cache', 'node_modules', 'packages/core/node_modules'], key_files: ['yarn.lock'] },
    });
    expect(found.notes).toContain('other packages with tests: packages/small; choose one with --package-path');
    // The person's choice wins.
    expect(detectTarget(dir, { packagePath: 'packages/small/' })).toMatchObject({ packagePath: 'packages/small', notes: [] });
  });

  it('installs yarn 1 with its lockfile frozen, bun through npx, and without a lockfile as it is', () => {
    const yarn1 = checkout({ 'package.json': { devDependencies: { jest: '1' }, scripts: { test: 'jest' } }, 'yarn.lock': '', 'lib/a.js': '' });
    expect(detectTarget(yarn1)).toMatchObject({ installCommand: 'corepack yarn install --frozen-lockfile', allowedPaths: ['lib/'] });
    const bun = checkout({ 'package.json': { packageManager: 'bun@1.2.19', devDependencies: { vitest: '1' }, scripts: { test: 'vitest' } }, 'bun.lock': '', 'src/a.ts': '' });
    const found = detectTarget(bun);
    expect(found.installCommand).toBe('npx --yes bun@1.2.19 install --frozen-lockfile');
    expect(found.notes).toContain('bun is not set up by the target CI (setup-node only): the install runs through npx');
    const loose = checkout({ 'package.json': { devDependencies: { vitest: '1' } }, 'src/a.ts': '' });
    expect(detectTarget(loose)).toMatchObject({ installCommand: 'npm install', notes: ['package.json has no test script: check that `npx vitest run` runs its tests'] });
    const pnpmLoose = checkout({ 'package.json': { packageManager: 'pnpm@9.0.0', devDependencies: { vitest: '1' } }, 'src/a.ts': '' });
    expect(detectTarget(pnpmLoose)).toMatchObject({ installCommand: 'npx --yes pnpm@9.0.0 install' });
    // pnpm with no version named: corepack picks one, as before.
    const pnpmAny = checkout({ 'package.json': { devDependencies: { vitest: '1' } }, 'pnpm-lock.yaml': '', 'src/a.ts': '' });
    expect(detectTarget(pnpmAny)).toMatchObject({ installCommand: 'corepack pnpm install --frozen-lockfile' });
    const yarnLoose = checkout({ 'package.json': { packageManager: 'yarn@4.0.0', devDependencies: { vitest: '1' } }, 'src/a.ts': '' });
    expect(detectTarget(yarnLoose)).toMatchObject({ installCommand: 'corepack yarn install' });
  });

  it('takes the runner the test script names when a package has both', () => {
    const both = { vitest: '1', jest: '1' };
    expect(detectTarget(checkout({ 'package.json': { devDependencies: both, scripts: { test: 'jest --ci' } }, 'src/a.ts': '' })).testRunner).toBe('jest');
    expect(detectTarget(checkout({ 'package.json': { devDependencies: both, scripts: { test: 'vitest' } }, 'src/a.ts': '' })).testRunner).toBe('vitest');
  });

  it('refuses a repo it cannot work on, and says why', () => {
    expect(() => detectTarget(checkout({ 'README.md': 'hi' }))).toThrow(/no package.json at the repo root/);
    expect(() => detectTarget(checkout({ 'package.json': '{ nope' }))).toThrow(DetectError);
    expect(() => detectTarget(checkout({ 'package.json': { devDependencies: { mocha: '1' } }, 'src/a.ts': '' }))).toThrow(/no package uses Vitest or Jest/);
    const dir = checkout({ 'package.json': { devDependencies: { vitest: '1' } }, 'src/a.ts': '', 'docs/package.json': {}, 'tools/package.json': { devDependencies: { mocha: '1' } } });
    expect(() => detectTarget(dir, { packagePath: 'nowhere' })).toThrow(/nowhere has no package.json/);
    expect(() => detectTarget(dir, { packagePath: 'docs' })).toThrow(/docs has no src\/ or lib\/ folder/);
    const noRunner = checkout({ 'package.json': {}, 'tools/package.json': {}, 'tools/src/a.ts': '' });
    expect(() => detectTarget(noRunner, { packagePath: 'tools' })).toThrow(/tools uses neither Vitest nor Jest/);
  });
});

describe('the small readers', () => {
  it('reads packageManager, a test script\'s variables, and counts source files only', () => {
    expect(parsePackageManagerField('pnpm@12.6.0+sha512.x')).toEqual({ name: 'pnpm', version: '12.6.0' });
    expect(parsePackageManagerField('yarn')).toEqual({ name: 'yarn' });
    expect(parsePackageManagerField('deno@2')).toBeUndefined();
    expect(parsePackageManagerField(42)).toBeUndefined();
    expect(parsePackageManagerField('npm@10.2.0-beta.1')).toEqual({ name: 'npm', version: '10.2.0-beta.1' });
    expect(parsePackageManagerField('pnpm@latest')).toBeUndefined();
    expect(parsePackageManagerField('pnpm@9.0.0+a+b')).toBeUndefined();
    expect(withoutTrailingSlashes('src///')).toBe('src');
    expect(withoutTrailingSlashes('///')).toBe('');
    expect(scriptEnv('cross-env TZ=UTC NODE_ENV="test" jest --ci')).toEqual({ TZ: 'UTC', NODE_ENV: 'test' });
    expect(scriptEnv('vitest --run FOO=bar')).toEqual({});
    const dir = checkout({ 'src/a.ts': '', 'src/a.spec.tsx': '', 'src/b.d.ts': '', 'src/node_modules/x.js': '', 'src/.hidden/y.ts': '', 'src/c.mjs': '', 'src/readme.md': '' });
    expect(countSourceFiles(join(dir, 'src'))).toBe(2);
    expect(countSourceFiles(join(dir, 'missing'))).toBe(0);
  });

  it('names SonarQube Cloud\'s project and organization the way its GitHub import does', () => {
    expect(sonarProjectKey('YashSoni998265/hono')).toBe('YashSoni998265_hono');
    expect(sonarOrganization('YashSoni998265/hono')).toBe('yashsoni998265');
  });

  it('quotes a YAML value only when it would not read back as the same string', () => {
    expect(yamlScalar('npx vitest run')).toBe('npx vitest run');
    expect(yamlScalar('.')).toBe('"."');
    expect(yamlScalar('24.21.0')).toBe('"24.21.0"');
    expect(yamlScalar('true')).toBe('"true"');
    expect(yamlScalar('a: b')).toBe('"a: b"');
  });
});

describe('renderTargetFile', () => {
  it('writes settings the schema accepts and the target CI renders from, with what was found in its comments', () => {
    const dir = checkout({
      'package.json': { packageManager: 'pnpm@12.6.0', scripts: { test: 'TZ=UTC vitest --run' }, devDependencies: { vitest: '5' } },
      'pnpm-lock.yaml': '',
      'src/a.ts': '',
      '.node-version': '24.21.0',
    });
    const { text, config } = renderTargetFile({
      upstream: 'honojs/hono',
      fork: 'YashSoni998265/hono',
      baseBranch: 'main',
      detected: detectTarget(dir),
      command: 'npm run onboard -- honojs/hono',
      date: '2026-12-20',
      source: 'targets/hono.yml',
    });
    expect(text.split('\n')[0]).toBe('# Our fork of honojs/hono, written by `npm run onboard -- honojs/hono` on 2026-12-20.');
    expect(text).toContain('# Found: pnpm 12.6.0 (pnpm-lock.yaml), Vitest, package folder ., base branch main, Node 24.21.0 (.node-version).');
    expect(config).toMatchObject({
      repo: 'github.com/YashSoni998265/hono',
      package_path: '.',
      install_command: 'npx --yes pnpm@12.6.0 install --frozen-lockfile',
      test_command: 'npx vitest run',
      test_runner: 'vitest',
      env: { TZ: 'UTC' },
      sonarqube_project: 'YashSoni998265_hono',
      sonarqube_organization: 'yashsoni998265',
      base_branch: 'main',
      allowed_paths: ['src/'],
      issue_types: ['MAINTAINABILITY', 'RELIABILITY'],
      stop_at: '06:55',
      dry_run: false,
      survey_only: false,
      ci: { node_version: '24.21.0', cache: { paths: ['node_modules'], key_files: ['pnpm-lock.yaml'] } },
      models: { writer: 'claude-sonnet-5-5', reporter: 'claude-opus-5-5' },
    });
    expect(renderTargetCi(config)).toContain('node-version: 24.21.0');
  });

  it('leaves the ci settings out when there is nothing to put in them', () => {
    const dir = checkout({ 'package.json': { devDependencies: { jest: '30' }, scripts: { test: 'jest' } }, 'package-lock.json': '{}', 'src/a.ts': '' });
    const { text, config } = renderTargetFile({ upstream: 'a/b', fork: 'me/b', baseBranch: 'master', detected: detectTarget(dir), command: 'x', date: '2026-12-20', source: 'targets/b.yml' });
    expect(text).not.toContain('ci:');
    expect(text).toContain('env: {}');
    expect(config.ci).toBeUndefined();
  });
});
