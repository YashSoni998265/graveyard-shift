import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NightLog, readEvents } from '../../src/log.ts';
import {
  MAX_HANDBACKS,
  describeIssueForPrompt,
  describeMutantForPrompt,
  handbackPrompt,
  loadPrompt,
  renderPrompt,
  runWriter,
  taskAPrompt,
  taskBPrompt,
} from '../../src/roles/writer.ts';
import { issuesByFile, readIssuesFile } from '../../src/tools/issues.ts';
import type { RunTirionOptions, TirionRunResult } from '../../src/tools/tirion.ts';
import { mutant } from '../helpers/mutants.ts';

const ISSUES = issuesByFile(readIssuesFile(join(import.meta.dirname, '..', '..', 'practice', 'issues.json')));
const PRICING_ISSUES = ISSUES.get('src/pricing.ts') ?? [];

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-writer-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const SURVIVOR = mutant({ line: 23, functionName: 'discountRate', original: 'total >= 100', replacement: 'total > 100', status: 'Survived' });

describe('renderPrompt', () => {
  it('fills placeholders and drops the blank lines an empty value leaves', () => {
    expect(renderPrompt('a {{x}} b\n\n{{y}}\n\nc {{x}}', { x: '1', y: '' })).toBe('a 1 b\n\nc 1');
  });

  it('names every placeholder with no value', () => {
    expect(() => renderPrompt('{{a}} {{b}} {{a}}', {})).toThrow('the prompt needs a value for {{a}}, {{b}}');
  });

  it('loads the three templates from prompts/', () => {
    for (const name of ['task-a-tests', 'task-b-fix', 'handback'] as const) {
      expect(loadPrompt(name)).toMatch(/\{\{[a-z_]+\}\}/);
    }
  });

  it('tells every task to reach the deferred tools through invoke_deferred_tool and to run only its own tests in the foreground (Run 4)', () => {
    // 21 of Run 4's Tirion runs left a command in the background, and 20 of them stopped early.
    for (const name of ['task-a-tests', 'task-a-replace', 'task-b-fix'] as const) {
      const prompt = loadPrompt(name).replaceAll(/\s+/g, ' ');
      expect(prompt).toContain('Call `task_output`, `task_stop` and `read_tool_output` only through `invoke_deferred_tool`');
      expect(prompt).toContain('Run only the tests of the file you work on, in the foreground, with a yield time long enough for them to finish.');
      expect(prompt).toContain('Never start the whole suite or Stryker: the Prover runs them after you finish.');
      expect(prompt).not.toContain('Run the tests with `{{test_command}}`');
    }
  });
});

describe('taskAPrompt', () => {
  it('lists the surviving mutants, the ranges and the rules the Prover checks', () => {
    const prompt = taskAPrompt({
      file: 'src/pricing.ts',
      packagePath: '.',
      ranges: [{ startLine: 23, endLine: 27 }, { startLine: 10, endLine: 16 }],
      mutants: [SURVIVOR],
      testCommand: 'npx vitest run',
      maxTestLines: 300,
    });
    expect(prompt).toContain('# Task A: strengthen the tests for `src/pricing.ts`');
    expect(prompt).toContain('on line 10-16, 23-27');
    expect(prompt).toContain('- line 23, in discountRate: `total >= 100` → `total > 100` (EqualityOperator, Survived)');
    expect(prompt).toContain('At most 300 test lines');
    expect(prompt).toContain('5 runs in a row');
    expect(prompt).toContain('`npx vitest run`');
    expect(prompt).not.toMatch(/\{\{/);
  });

  it('refuses a task with nothing to catch', () => {
    expect(() => taskAPrompt({ file: 'a', packagePath: '.', ranges: [], mutants: [], testCommand: 't', maxTestLines: 1 })).toThrow(/at least one mutant/);
  });

  it('writes each mutant on one line', () => {
    expect(describeMutantForPrompt(mutant({ line: 4, original: 'a\n   && b', replacement: 'true' }))).toBe(
      '- line 4, in f: `a && b` → `true` (EqualityOperator, Killed)',
    );
  });
});

describe('taskBPrompt', () => {
  it('starts by reading the file\u2019s issues and each rule with the SonarQube tools', () => {
    const prompt = taskBPrompt({
      file: 'src/pricing.ts',
      packagePath: '.',
      issues: PRICING_ISSUES,
      sonarProject: 'OWNER_NAME',
      testCommand: 'yarn vitest --run',
      maxLines: 120,
    });
    // A project key and a file key together are refused by SonarQube ("All components must have the same qualifier").
    expect(prompt).toContain('`search_sonar_issues_in_projects` with `files: ["graveyard-practice:src/pricing.ts"]` and `issueStatuses: ["OPEN"]`');
    expect(prompt).not.toContain('projectKeys: [');
    expect(prompt).toContain('in\n   project `OWNER_NAME`');
    expect(prompt).toContain('`show_rule` with `key` set to each rule (`typescript:S3257`, `typescript:S6660`, `typescript:S3358`)');
    expect(prompt.indexOf('search_sonar_issues_in_projects')).toBeLessThan(prompt.indexOf('## Step 2'));
    expect(prompt).toContain('- `PRACTICE-0003` typescript:S3358, line 33: Extract this nested ternary operation into an independent statement.');
    expect(prompt).toContain('At most 120 lines changed');
    expect(prompt).not.toMatch(/\{\{/);
  });

  it('in practice mode reads only the rules, since SonarQube has no project', () => {
    const prompt = taskBPrompt({ file: 'src/text.ts', packagePath: '.', issues: ISSUES.get('src/text.ts') ?? [], testCommand: 't', maxLines: 120 });
    expect(prompt).toContain('This is practice mode');
    expect(prompt).toContain('`show_rule`');
    expect(prompt).not.toContain('search_sonar_issues_in_projects');
  });

  it('refuses a task with no issues, and names file-level issues', () => {
    expect(() => taskBPrompt({ file: 'a', packagePath: '.', issues: [], testCommand: 't', maxLines: 1 })).toThrow(/at least one issue/);
    const fileLevel = { ...PRICING_ISSUES[0], key: 'K', rule: 'r', component: 'p:a', message: 'm', impacts: [] };
    delete (fileLevel as { textRange?: unknown }).textRange;
    delete (fileLevel as { line?: unknown }).line;
    expect(describeIssueForPrompt(fileLevel)).toBe('- `K` r, whole file: m');
  });
});

describe('handbackPrompt', () => {
  it('hands back the Prover\u2019s reasons', () => {
    const prompt = handbackPrompt({ task: 'A', file: 'src/pricing.ts', attempt: 1, reasons: ['still not caught: line 23', 'full suite fails'] });
    expect(prompt).toContain('# Hand-back 1 of 2: task A on `src/pricing.ts` is not done yet');
    expect(prompt).toContain('- still not caught: line 23\n- full suite fails');
    expect(prompt).not.toContain('quality gate');
    expect(prompt).not.toMatch(/\{\{|\n\n\n/);
  });

  it('after a failed gate, tells Tirion to read the PR\u2019s gate, issues and rules with the SonarQube tools', () => {
    const prompt = handbackPrompt({ task: 'B', file: 'src/a.ts', attempt: 2, reasons: [], gate: { sonarProject: 'OWNER_NAME', pullRequest: '17' } });
    expect(prompt).toContain('quality gate failed on pull request #17');
    expect(prompt).toContain('`get_project_quality_gate_status` with `projectKey: "OWNER_NAME"` and `pullRequest: "17"`');
    expect(prompt).toContain('`search_sonar_issues_in_projects` with `projectKeys: ["OWNER_NAME"]`, `pullRequest: "17"`');
    expect(prompt).toContain('`show_rule` for the rule of each issue');
    expect(prompt).not.toContain('The checks that failed');
  });

  it('refuses a hand-back past the budget or with nothing to say', () => {
    expect(MAX_HANDBACKS).toBe(2);
    expect(() => handbackPrompt({ task: 'A', file: 'a', attempt: 3, reasons: ['x'] })).toThrow(/outside 1-2/);
    expect(() => handbackPrompt({ task: 'A', file: 'a', attempt: 0, reasons: ['x'] })).toThrow(/outside/);
    expect(() => handbackPrompt({ task: 'A', file: 'a', attempt: 1, reasons: [] })).toThrow(/reasons, a failed gate/);
  });
});

describe('runWriter', () => {
  function fakeTirion(result: Partial<TirionRunResult>, calls: RunTirionOptions[]) {
    return (options: RunTirionOptions): Promise<TirionRunResult> => {
      calls.push(options);
      return Promise.resolve({
        status: 'succeeded',
        exitCode: 0,
        attempts: [],
        savingsSource: 'not_reported',
        sonarCalls: [],
        ...result,
      });
    };
  }

  it('saves task.md, runs Tirion, logs each SonarQube call and the cost and savings', async () => {
    const log = new NightLog({ dir: join(root, 'night-a'), now: () => new Date(2026, 11, 18, 2, 10) });
    const calls: RunTirionOptions[] = [];
    const run = await runWriter({
      task: 'B',
      file: 'src/pricing.ts',
      prompt: 'fix it',
      label: 'b-1',
      workDir: '/work/repo',
      outDir: join(root, 'files', 'pricing'),
      model: 'claude-sonnet-5-5',
      log,
      tirion: fakeTirion(
        {
          sessionId: 'sess_1',
          costUsdMicros: 520_000,
          savingsUsdMicros: 300_000,
          savingsSource: 'tirion_savings',
          sonarCalls: [
            { callId: 'c1', tool: 'show_rule', arguments: { key: 'typescript:S3358' }, status: 'Success', isError: false, resultPreview: '{"name":"Ternary"}' },
            { callId: 'c2', tool: 'search_sonar_issues_in_projects', arguments: { files: ['x'.repeat(200)] }, status: 'Error', isError: true },
            { callId: 'c3', tool: 'show_rule', arguments: {} },
          ],
        },
        calls,
      ),
      tirionOptions: { runnerTimeoutMs: 5 },
    });
    const dir = join(root, 'files', 'pricing', 'writer-b-1');
    expect(calls).toEqual([{ runnerTimeoutMs: 5, promptFile: join(dir, 'task.md'), workDir: '/work/repo', model: 'claude-sonnet-5-5', transcriptDir: dir }]);
    expect(readFileSync(join(dir, 'task.md'), 'utf8')).toBe('fix it');
    expect(JSON.parse(readFileSync(run.resultPath, 'utf8'))).toMatchObject({ task: 'B', label: 'b-1', sessionId: 'sess_1' });

    const lines = readFileSync(log.logPath, 'utf8').trim().split('\n');
    expect(lines[0]).toBe('02:10  writer      task B run b-1: Tirion on src/pricing.ts (claude-sonnet-5-5, new session)');
    expect(lines[1]).toBe('02:10  writer      b-1: SonarQube show_rule key="typescript:S3358" → Success');
    expect(lines[2]).toMatch(/b-1: SonarQube search_sonar_issues_in_projects files=\["x+\.\.\. → error \(Error\)$/);
    expect(lines[3]).toContain('SonarQube show_rule  → no result');
    expect(lines[4]).toBe(
      '02:10  writer      task B run b-1: Tirion finished (exit 0), session sess_1, cost $0.5200, saved $0.3000, 3 SonarQube calls',
    );
    const events = readEvents(log.eventsPath);
    expect(events.map((event) => event.type)).toEqual(['writer.started', 'writer.sonar_call', 'writer.sonar_call', 'writer.sonar_call', 'writer.finished']);
    expect(events[1]?.data).toMatchObject({ tool: 'show_rule', arguments: { key: 'typescript:S3358' }, result: '{"name":"Ternary"}' });
    expect(events[4]?.data).toMatchObject({ costUsdMicros: 520_000, savingsSource: 'tirion_savings', sonarCalls: 3 });
  });

  it('resumes the session for a hand-back and says how Tirion ended', async () => {
    const log = new NightLog({ dir: join(root, 'night-b'), now: () => new Date(2026, 11, 18, 3, 0) });
    const calls: RunTirionOptions[] = [];
    const run = await runWriter({
      task: 'A',
      file: 'src/text.ts',
      prompt: 'again',
      label: 'a-2',
      workDir: '/w',
      outDir: join(root, 'files', 'text'),
      model: 'm',
      resumeSessionId: 'sess_9',
      log,
      tirion: fakeTirion({ status: 'tirion_timeout', exitCode: 143, attempts: [{} as never, {} as never], sessionId: 'sess_9' }, calls),
    });
    expect(calls[0]?.resumeSessionId).toBe('sess_9');
    expect(calls[0]?.promptFile).toBe(join(root, 'files', 'text', 'writer-a-2', 'handback.md'));
    expect(run.promptPath.endsWith('handback.md')).toBe(true);
    const lines = readFileSync(log.logPath, 'utf8').trim().split('\n');
    expect(lines[0]).toContain('(m, hand-back, resuming sess_9)');
    expect(lines[1]).toContain(
      'Tirion stopped by its own --timeout (exit 143, after one retry for exit 75), session sess_9, cost not reported, savings not reported, 0 SonarQube calls',
    );
  });

  it('runs without a log', async () => {
    const run = await runWriter({
      task: 'A',
      file: 'a',
      prompt: 'p',
      label: 'a-1',
      workDir: '/w',
      outDir: join(root, 'files', 'quiet'),
      model: 'm',
      tirion: fakeTirion({ status: 'runner_timeout', exitCode: 1 }, []),
    });
    expect(run.status).toBe('runner_timeout');
    expect(existsSync(run.resultPath)).toBe(true);
  });
});
