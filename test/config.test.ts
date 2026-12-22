import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import {
  CONFIG_ROOT,
  ConfigError,
  DEFAULT_CONFIG_PATH,
  loadConfig,
  parseConfig,
  readsVitestConfig,
  validateConfig,
} from '../src/config.ts';
import { repoTempDir } from './helpers/repo-tmp.ts';

function modelsOf(settings: Record<string, unknown>): Record<string, unknown> {
  return settings.models as Record<string, unknown>;
}

function validSettings(): Record<string, unknown> {
  return {
    repo: 'github.com/octo/widgets',
    package_path: '.',
    install_command: 'npm ci',
    test_command: 'npx vitest --run',
    test_runner: 'vitest',
    sonarqube_project: 'octo_widgets',
    base_branch: 'main',
    allowed_paths: ['src/'],
    issue_types: ['MAINTAINABILITY', 'RELIABILITY'],
    max_prs_per_night: 8,
    max_lines_changed_per_fix: 120,
    max_test_lines_per_file: 300,
    budget_usd: 15,
    stop_at: '06:55',
    min_hours: 6,
    report: { discord_webhook_env: 'DISCORD_WEBHOOK_URL' },
    dry_run: false,
    survey_only: false,
    models: {
      writer: 'claude-sonnet-5-5',
      scout: 'claude-haiku-5-5',
      gatekeeper: 'claude-haiku-5-5',
      prover: 'claude-sonnet-5-5',
      reporter: 'claude-opus-5-5',
    },
  };
}

function problemsOf(run: () => unknown): readonly string[] {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).problems;
  }
  throw new Error('expected a ConfigError');
}

function problemsFor(changes: Record<string, unknown>): readonly string[] {
  return problemsOf(() => validateConfig({ ...validSettings(), ...changes }));
}

describe('loadConfig', () => {
  let dir: string;

  beforeAll(() => {
    dir = repoTempDir('config-');
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('loads the sample graveyard.yml in the repo root', () => {
    const config = loadConfig(DEFAULT_CONFIG_PATH);
    expect(config.test_runner).toBe('vitest');
    expect(config.issue_types).toEqual(['MAINTAINABILITY', 'RELIABILITY']);
    expect(config.stop_at).toBe('06:55');
    expect(config.report.discord_webhook_env).toBe('DISCORD_WEBHOOK_URL');
    expect(config.report.voice).toBe('Samantha');
    expect(config.models.reporter).toBe('claude-opus-5-5');
    expect(config.dry_run).toBe(false);
  });

  it('loads the cron-parser target with its TZ setting', () => {
    const config = loadConfig('targets/cron-parser.yml');
    expect(config.env).toEqual({ TZ: 'UTC' });
    expect(config.test_command).toBe('npx jest');
    expect(config.sonarqube_organization).toBe('yashsoni998265');
  });

  it("runs each target's own formatter, the one its CI's format check uses", () => {
    expect(loadConfig('targets/cron-parser.yml').format_command).toBe('npx prettier --write --ignore-unknown');
    expect(loadConfig('targets/actual.yml').format_command).toBe('corepack yarn oxfmt --no-error-on-unmatched-pattern');
    expect(loadConfig('targets/hono.yml').format_command).toBe('npx vp fmt --no-error-on-unmatched-pattern');
  });

  it('loads a file from a given path', () => {
    const path = join(dir, 'custom.yml');
    writeFileSync(path, stringify({ ...validSettings(), budget_usd: 2.5 }));
    expect(loadConfig(path).budget_usd).toBe(2.5);
  });

  it('accepts a .yaml file and a relative path, ".." included, that stays in the repo', () => {
    const path = join(dir, 'custom.yaml');
    writeFileSync(path, stringify({ ...validSettings(), budget_usd: 3 }));
    expect(loadConfig(relative(process.cwd(), path)).budget_usd).toBe(3);
    expect(loadConfig('src/../graveyard.yml').test_runner).toBe('vitest');
  });

  it('reports a missing file with a hint', () => {
    const path = join(dir, 'missing.yml');
    const error = (() => {
      try {
        loadConfig(path);
      } catch (caught) {
        return caught as ConfigError;
      }
      throw new Error('expected a ConfigError');
    })();
    expect(error).toBeInstanceOf(ConfigError);
    expect(error.source).toBe(path);
    expect(error.problems).toEqual([
      'file not found (copy the sample graveyard.yml or pass --config)',
    ]);
    expect(error.message).toBe(
      `${path} is invalid:\n  - file not found (copy the sample graveyard.yml or pass --config)`,
    );
  });

  it('reports a directory given as the settings file', () => {
    const folder = join(dir, 'folder.yml');
    mkdirSync(folder);
    expect(problemsOf(() => loadConfig(folder))).toEqual(['is a directory, not a file']);
  });

  it('reports a path through a file and a symbolic link loop', () => {
    expect(problemsOf(() => loadConfig('graveyard.yml/x.yml'))).toEqual(['a folder in the path is a file']);
    const loop = join(dir, 'loop.yml');
    symlinkSync(loop, loop);
    expect(problemsOf(() => loadConfig(loop))).toEqual(['too many symbolic links (a link loop?)']);
  });

  it.skipIf(process.getuid?.() === 0)('reports a file it may not read', () => {
    const path = join(dir, 'locked.yml');
    writeFileSync(path, stringify(validSettings()));
    chmodSync(path, 0o000);
    try {
      expect(problemsOf(() => loadConfig(path))).toEqual(['permission denied']);
    } finally {
      chmodSync(path, 0o600);
    }
  });

  it('names the file in validation errors', () => {
    const path = join(dir, 'bad.yml');
    writeFileSync(path, stringify({ ...validSettings(), test_runner: 'mocha' }));
    expect(() => loadConfig(path)).toThrow(`${path} is invalid:\n  - test_runner: must be vitest or jest`);
  });
});

describe('loadConfig refuses settings files outside the repository', () => {
  let inside: string;
  let outside: string;
  const outsideMessage = `is outside the repository (${CONFIG_ROOT}); only files inside it are accepted`;

  beforeAll(() => {
    inside = repoTempDir('config-refuse-');
    outside = mkdtempSync(join(tmpdir(), 'graveyard-config-'));
    writeFileSync(join(outside, 'elsewhere.yml'), stringify(validSettings()));
  });

  afterAll(() => {
    rmSync(inside, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('refuses an absolute path outside the repo, even to a valid file', () => {
    const path = join(outside, 'elsewhere.yml');
    const error = (() => {
      try {
        loadConfig(path);
      } catch (caught) {
        return caught as ConfigError;
      }
      throw new Error('expected a ConfigError');
    })();
    expect(error).toBeInstanceOf(ConfigError);
    expect(error.message).toBe(`${path} is invalid:\n  - ${outsideMessage}`);
  });

  it('refuses ".." out of the repo without saying whether the file exists', () => {
    expect(problemsOf(() => loadConfig('../graveyard.yml'))).toEqual([outsideMessage]);
    expect(problemsOf(() => loadConfig('../no-such-file.yml'))).toEqual([outsideMessage]);
    expect(problemsOf(() => loadConfig('/etc/hosts.yml'))).toEqual([outsideMessage]);
  });

  it('refuses a symbolic link in the repo that points outside it', () => {
    const link = join(inside, 'link.yml');
    symlinkSync(join(outside, 'elsewhere.yml'), link);
    const target = realpathSync(join(outside, 'elsewhere.yml'));
    expect(problemsOf(() => loadConfig(link))).toEqual([
      `resolves to ${target}, which is outside the repository (${CONFIG_ROOT}); only files inside it are accepted`,
    ]);
  });

  it('accepts only .yml and .yaml files', () => {
    for (const path of ['package.json', '.env', '/etc/passwd', 'graveyard.yml.bak', 'graveyard.YML', 'graveyard']) {
      expect(problemsOf(() => loadConfig(path)), path).toEqual(['must be a .yml or .yaml file']);
    }
  });

  it('refuses a .yml link to a file of another kind', () => {
    const link = join(inside, 'package.yml');
    symlinkSync(join(CONFIG_ROOT, 'package.json'), link);
    expect(problemsOf(() => loadConfig(link))).toEqual([
      `resolves to ${realpathSync(join(CONFIG_ROOT, 'package.json'))}, which is not a .yml or .yaml file`,
    ]);
  });

  it('refuses an empty path and a NUL character', () => {
    expect(problemsOf(() => loadConfig(''))).toEqual(['the path is empty']);
    expect(problemsOf(() => loadConfig('graveyard.yml\0.yml'))).toEqual(['the path contains a NUL character']);
  });
});

describe('parseConfig', () => {
  it('accepts valid settings and defaults dry_run to false', () => {
    const settings = validSettings();
    delete settings.dry_run;
    const config = parseConfig(stringify(settings));
    expect(config.dry_run).toBe(false);
    expect(config.repo).toBe('github.com/octo/widgets');
  });

  it('reads an unquoted 24-hour stop_at as text', () => {
    const text = stringify(validSettings()).replace(/stop_at: .*/, 'stop_at: 23:30');
    expect(parseConfig(text).stop_at).toBe('23:30');
  });

  it('rejects an empty file', () => {
    expect(problemsOf(() => parseConfig(''))).toEqual(['the file is empty']);
    expect(problemsOf(() => parseConfig('# only a comment\n'))).toEqual(['the file is empty']);
  });

  it('rejects YAML syntax errors', () => {
    const problems = problemsOf(() => parseConfig('repo: [unclosed\n'));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^YAML syntax error: /);
  });

  it('rejects duplicate keys', () => {
    const problems = problemsOf(() => parseConfig('repo: a\nrepo: b\n'));
    expect(problems[0]).toMatch(/^YAML syntax error: .*unique/i);
  });

  it('rejects a list or a plain value at the top level', () => {
    expect(problemsOf(() => parseConfig('- a\n- b\n'))).toEqual([
      'expected a mapping of settings, got a list',
    ]);
    expect(problemsOf(() => parseConfig('just text\n'))).toEqual([
      'expected a mapping of settings, got a string',
    ]);
    expect(problemsOf(() => parseConfig('null\n'))).toEqual([
      'expected a mapping of settings, got null',
    ]);
  });

  it('uses graveyard.yml as the default source name', () => {
    expect(() => parseConfig('')).toThrow('graveyard.yml is invalid:');
  });
});

describe('validateConfig', () => {
  it('returns the settings unchanged when they are valid, with env and excluded_paths defaulting to none and the voice to Samantha', () => {
    expect(validateConfig(validSettings())).toEqual({
      ...validSettings(),
      env: {},
      excluded_paths: [],
      report: { discord_webhook_env: 'DISCORD_WEBHOOK_URL', voice: 'Samantha' },
      models: { ...modelsOf(validSettings()), provider: 'anthropic' },
    });
  });

  it("takes the agents' way to their models: anthropic by default, or claude_code, and nothing else", () => {
    const settings = validSettings();
    expect(validateConfig({ ...settings, models: { ...modelsOf(settings), provider: 'claude_code' } }).models.provider).toBe('claude_code');
    expect(problemsOf(() => validateConfig({ ...settings, models: { ...modelsOf(settings), provider: 'openai' } }))).toEqual(['models.provider: must be anthropic or claude_code']);
  });

  it('runs every target and the sample settings on Claude Code for Run 4, with Hono at 15 pull requests and Actual at 30', () => {
    for (const path of ['graveyard.yml', 'targets/hono.yml', 'targets/actual.yml', 'targets/cron-parser.yml']) {
      expect(loadConfig(path).models.provider, path).toBe('claude_code');
    }
    expect(loadConfig('targets/hono.yml').max_prs_per_night).toBe(15);
    expect(loadConfig('targets/actual.yml').max_prs_per_night).toBe(30);
  });

  it('rejects null at the top level', () => {
    expect(problemsOf(() => validateConfig(null))).toEqual([
      'expected a mapping of settings, got null',
    ]);
  });

  it('says which settings are missing', () => {
    const settings = validSettings();
    delete settings.repo;
    delete settings.models;
    expect(problemsOf(() => validateConfig(settings))).toEqual([
      'repo: is required',
      'models: is required',
    ]);
  });

  it('says which nested setting is missing', () => {
    const settings = validSettings();
    settings.models = { writer: 'a', scout: 'b', gatekeeper: 'c', prover: 'd' };
    expect(problemsOf(() => validateConfig(settings))).toEqual(['models.reporter: is required']);
  });

  it('rejects unknown settings, top-level and nested', () => {
    expect(problemsFor({ max_prs: 3, budget: 1 })).toEqual(['unknown settings: max_prs, budget']);
    expect(
      problemsFor({ report: { discord_webhook_env: 'X', slack: 'y' } }),
    ).toEqual(['unknown setting in report: slack']);
  });

  it('refuses SECURITY issues with a reason', () => {
    expect(problemsFor({ issue_types: ['RELIABILITY', 'SECURITY'] })).toEqual([
      'issue_types[1]: SECURITY is not allowed: security issues always go to a person',
    ]);
  });

  it('rejects other issue types and an empty list', () => {
    expect(problemsFor({ issue_types: ['BUG'] })).toEqual([
      'issue_types[0]: must be MAINTAINABILITY or RELIABILITY',
    ]);
    expect(problemsFor({ issue_types: [] })).toEqual([
      'issue_types: must list at least one issue type',
    ]);
  });

  it('rejects a repo that is not github.com/OWNER/NAME', () => {
    for (const repo of ['octo/widgets', 'https://github.com/octo/widgets', 'github.com/octo']) {
      expect(problemsFor({ repo })).toEqual(['repo: must look like github.com/OWNER/NAME']);
    }
  });

  it('rejects paths outside the repo', () => {
    expect(problemsFor({ package_path: '/abs/path' })).toEqual([
      'package_path: must be a path inside the repo (relative, without "..")',
    ]);
    expect(problemsFor({ allowed_paths: ['src/', '../other'] })).toEqual([
      'allowed_paths[1]: must be a path inside the repo (relative, without "..")',
    ]);
    expect(problemsFor({ allowed_paths: [] })).toEqual([
      'allowed_paths: must list at least one path',
    ]);
  });

  it('rejects blank commands', () => {
    expect(problemsFor({ test_command: '   ' })).toEqual(['test_command: must not be empty']);
  });

  it('rejects the wrong types with what it got', () => {
    expect(problemsFor({ max_prs_per_night: '8' })).toEqual([
      'max_prs_per_night: must be a number, got a string',
    ]);
    expect(problemsFor({ allowed_paths: 'src/' })).toEqual([
      'allowed_paths: must be a list, got a string',
    ]);
    expect(problemsFor({ dry_run: 'yes' })).toEqual(['dry_run: must be a boolean, got a string']);
    expect(problemsFor({ models: ['a'] })).toEqual(['models: must be a mapping, got a list']);
  });

  it('rejects caps that are not positive whole numbers', () => {
    expect(problemsFor({ max_prs_per_night: 0 })).toEqual([
      'max_prs_per_night: must be greater than 0',
    ]);
    expect(problemsFor({ max_test_lines_per_file: 2.5 })).toEqual([
      'max_test_lines_per_file: must be a whole number',
    ]);
    expect(problemsFor({ budget_usd: -1 })).toEqual(['budget_usd: must be greater than 0']);
  });

  it('checks min_hours is between 0 and 24', () => {
    expect(problemsFor({ min_hours: 0 })).toEqual(['min_hours: must be greater than 0']);
    expect(problemsFor({ min_hours: 25 })).toEqual(['min_hours: must be at most 24']);
    expect(validateConfig({ ...validSettings(), min_hours: 24 }).min_hours).toBe(24);
  });

  it('checks stop_at is a 24-hour time', () => {
    for (const stop_at of ['24:00', '6:55', '06:60', '0655']) {
      expect(problemsFor({ stop_at })).toEqual([
        'stop_at: must be a 24-hour time in quotes, like "06:55"',
      ]);
    }
    expect(validateConfig({ ...validSettings(), stop_at: '00:00' }).stop_at).toBe('00:00');
  });

  it('checks the Discord webhook setting names an environment variable', () => {
    expect(problemsFor({ report: { discord_webhook_env: 'https://discord.com/x' } })).toEqual([
      'report.discord_webhook_env: must be an environment variable name, like DISCORD_WEBHOOK_URL',
    ]);
  });

  it("names the voice note's macOS voice in report.voice: Samantha by default, never empty", () => {
    expect(validateConfig(validSettings()).report.voice).toBe('Samantha');
    expect(validateConfig({ ...validSettings(), report: { discord_webhook_env: 'X', voice: ' Daniel ' } }).report.voice).toBe('Daniel');
    expect(problemsFor({ report: { discord_webhook_env: 'X', voice: ' ' } })).toEqual(['report.voice: must name a macOS voice, like Samantha']);
  });

  it('defaults env to none and sonarqube_organization to unset', () => {
    const config = validateConfig(validSettings());
    expect(config.env).toEqual({});
    expect(config.sonarqube_organization).toBeUndefined();
  });

  it('accepts env settings for the target\u2019s tests and Stryker, and the SonarQube organization', () => {
    const config = validateConfig({ ...validSettings(), env: { TZ: 'UTC', NODE_OPTIONS: '--max-old-space-size=4096' }, sonarqube_organization: 'octo' });
    expect(config.env).toEqual({ TZ: 'UTC', NODE_OPTIONS: '--max-old-space-size=4096' });
    expect(config.sonarqube_organization).toBe('octo');
  });

  it('takes null in env as a variable left out', () => {
    expect(validateConfig({ ...validSettings(), env: { NO_COLOR: null, TZ: 'UTC' } }).env).toEqual({ NO_COLOR: null, TZ: 'UTC' });
    expect(problemsFor({ env: { PATH: null } })).toEqual(['env.PATH: is set by the crew and cannot be changed here']);
  });

  it('refuses env names that are not variable names or that the crew sets, and values on several lines', () => {
    expect(problemsFor({ env: { 'not-a-name': 'x' } })).toEqual(['env.not-a-name: must be an environment variable name, like TZ']);
    expect(problemsFor({ env: { PATH: '/tmp' } })).toEqual(['env.PATH: is set by the crew and cannot be changed here']);
    expect(problemsFor({ env: { TZ: 'UTC\nX=1' } })).toEqual(['env.TZ: must be one line']);
    expect(problemsFor({ env: { TZ: 0 } })).toEqual(['env.TZ: must be a string, got a number']);
    expect(problemsFor({ sonarqube_organization: ' ' })).toEqual(['sonarqube_organization: must not be empty']);
  });

  it('accepts excluded_paths inside the repo', () => {
    expect(validateConfig({ ...validSettings(), excluded_paths: ['src/helper/adapter/', 'src/a.ts'] }).excluded_paths).toEqual(['src/helper/adapter/', 'src/a.ts']);
    expect(problemsFor({ excluded_paths: ['../x'] })).toEqual(['excluded_paths[0]: must be a path inside the repo (relative, without "..")']);
  });

  it('accepts a format_command of plain words, and leaves it unset by default', () => {
    expect(validateConfig(validSettings()).format_command).toBeUndefined();
    expect(validateConfig({ ...validSettings(), format_command: 'npx prettier --write --ignore-unknown' }).format_command).toBe('npx prettier --write --ignore-unknown');
  });

  it('refuses a format_command a shell would read differently, or a blank one', () => {
    const plain = 'format_command: must be plain words: it runs without a shell (no quotes, pipes, redirects, variables or globs)';
    expect(problemsFor({ format_command: 'npx vp fmt "src/**/*.ts"' })).toEqual([plain]);
    expect(problemsFor({ format_command: 'npx prettier --write && git add .' })).toEqual([plain]);
    expect(problemsFor({ format_command: ' ' })).toEqual(['format_command: must not be empty']);
  });

  it('accepts vitest settings with a test command that reads the crew\'s Vitest settings', () => {
    const vitest = { projects: ['main', 'jsx-*'], exclude: ['build/**'] };
    for (const test_command of ['npx vitest run --config vitest.graveyard-shift.config.mts', 'npx vitest run --config=vitest.graveyard-shift.config.mts --silent']) {
      expect(validateConfig({ ...validSettings(), test_command, vitest }).vitest).toEqual(vitest);
    }
    expect(readsVitestConfig('npx vitest run --config', 'vitest.graveyard-shift.config.mts')).toBe(false);
    expect(readsVitestConfig('npx vitest run --config vitest.config.ts', 'vitest.graveyard-shift.config.mts')).toBe(false);
  });

  it('refuses vitest settings the crew could not keep to', () => {
    const command = { test_command: 'npx vitest run --config vitest.graveyard-shift.config.mts' };
    expect(problemsFor({ vitest: { projects: ['main'] } })).toEqual([
      "test_command: must read the crew's Vitest settings when vitest is set: add --config vitest.graveyard-shift.config.mts",
    ]);
    expect(problemsFor({ ...command, test_runner: 'jest', vitest: { projects: ['main'] } })).toEqual(['vitest: is for Vitest only (test_runner is jest)']);
    expect(problemsFor({ ...command, vitest: { projects: [] } })).toEqual(['vitest.projects: must list at least one project']);
    expect(problemsFor({ ...command, vitest: { projects: ["main'); evil('"] } })).toEqual([
      'vitest.projects[0]: must be a Vitest project name (letters, digits, . : @ _ - and *)',
    ]);
    expect(problemsFor({ ...command, vitest: { exclude: ['../build/**'] } })).toEqual([
      'vitest.exclude[0]: must be a glob inside the package folder (relative, without ".."; letters, digits, . _ - / and *)',
    ]);
    expect(problemsFor({ ...command, vitest: { exclude: ['build/**"]})'] } })).toHaveLength(1);
    expect(problemsFor({ ...command, vitest: { project: ['main'] } })).toEqual(['unknown setting in vitest: project']);
  });

  it('lists every problem at once', () => {
    const problems = problemsFor({ test_runner: 'mocha', budget_usd: 0, extra: true });
    expect(problems).toHaveLength(3);
    expect(problems).toContain('test_runner: must be vitest or jest');
    expect(problems).toContain('budget_usd: must be greater than 0');
    expect(problems).toContain('unknown setting: extra');
  });
});
