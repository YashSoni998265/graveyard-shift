import { describe, expect, it } from 'vitest';
import {
  PASSED_ENV,
  ProcessStartError,
  commandWords,
  minimalEnv,
  runProcess,
  splitCommand,
} from '../../src/tools/process.ts';

const node = process.execPath;

describe('splitCommand and commandWords', () => {
  it('splits a plain command on whitespace', () => {
    expect(splitCommand('  yarn vitest   --run ')).toEqual(['yarn', 'vitest', '--run']);
    expect(commandWords('npx vitest run')).toEqual(['npx', 'vitest', 'run']);
  });

  it('refuses anything a shell would read differently', () => {
    for (const command of ['npm test | tee out', 'npm test && rm -rf /', 'echo $HOME', "vitest -t 'a b'", 'jest src/*.ts', 'a > b']) {
      expect(() => splitCommand(command), command).toThrow(/without a shell/);
    }
  });

  it('refuses an empty command', () => {
    expect(() => splitCommand('   ')).toThrow(/empty/);
    expect(() => commandWords([])).toThrow(/empty/);
    expect(() => commandWords([''])).toThrow(/empty/);
  });

  it('copies a command given as words', () => {
    const words = ['node', '-e', "console.log('a b')"];
    const copy = commandWords(words);
    expect(copy).toEqual(words);
    expect(copy).not.toBe(words);
  });
});

describe('minimalEnv', () => {
  it('passes only the listed host variables, plus CI mode and no colours', () => {
    const env = minimalEnv({ PATH: '/bin', HOME: '/home/me', GITHUB_TOKEN: 'secret', SONARQUBE_TOKEN: 'secret' });
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/me', CI: 'true', FORCE_COLOR: '0', NO_COLOR: '1' });
    expect(PASSED_ENV).not.toContain('GITHUB_TOKEN');
  });

  it('adds extra variables last', () => {
    expect(minimalEnv({}, { CI: 'false', EXTRA: '1' })).toEqual({ CI: 'false', FORCE_COLOR: '0', NO_COLOR: '1', EXTRA: '1' });
  });

  it('leaves out the variables extra sets to null, even the crew\'s own (a target whose tests need colours)', () => {
    const env = minimalEnv({ PATH: '/bin', LANG: 'C' }, { NO_COLOR: null, LANG: null, TZ: 'UTC' });
    expect(env).toEqual({ PATH: '/bin', CI: 'true', FORCE_COLOR: '0', TZ: 'UTC' });
    // Hono checks whether NO_COLOR is there at all, not its value.
    expect('NO_COLOR' in env).toBe(false);
  });
});

describe('runProcess', () => {
  it('collects the exit code, stdout and stderr', async () => {
    const result = await runProcess([node, '-e', "process.stdout.write('out'); process.stderr.write('err'); process.exit(3)"], {
      cwd: process.cwd(),
    });
    expect(result.exitCode).toBe(3);
    expect(result.timedOut).toBe(false);
    expect(result.stdout).toBe('out');
    expect(result.output).toContain('out');
    expect(result.output).toContain('err');
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('keeps no secret from the host environment by default', async () => {
    process.env.GRAVEYARD_TEST_SECRET = 'do-not-leak';
    try {
      const result = await runProcess([node, '-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env)))'], {
        cwd: process.cwd(),
      });
      const keys = JSON.parse(result.stdout) as string[];
      expect(keys).not.toContain('GRAVEYARD_TEST_SECRET');
      expect(keys).toContain('CI');
    } finally {
      delete process.env.GRAVEYARD_TEST_SECRET;
    }
  });

  it('keeps only the end of long output', async () => {
    const result = await runProcess([node, '-e', "process.stdout.write('a'.repeat(5000) + 'END')"], {
      cwd: process.cwd(),
      maxOutputChars: 100,
    });
    expect(result.output).toHaveLength(100);
    expect(result.output.endsWith('END')).toBe(true);
  });

  it('stops a process that runs past its time limit', async () => {
    const result = await runProcess([node, '-e', 'setTimeout(() => {}, 30000)'], { cwd: process.cwd(), timeoutMs: 200 });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(result.signal).toBe('SIGTERM');
  });

  it('rejects when the program cannot be started', async () => {
    await expect(runProcess(['graveyard-no-such-program'], { cwd: process.cwd() })).rejects.toThrow(ProcessStartError);
    await expect(runProcess([node], { cwd: '/graveyard/no/such/folder' })).rejects.toThrow(/could not start/);
  });
});
