// The lines Run 4's test run's report (runs/2026-12-22-1942, 19:42 to 19:46) got wrong, read again from that run's own
// records: its events (test/fixtures/run4-test/events.jsonl, copied line for line, the home folder written as ~) and the
// first line of each Writer run's Tirion transcript (its stream header, which names the provider it ran on). Every time
// is read in the run's own zone (IST), so these pass the same with TZ=UTC as with TZ=Asia/Kolkata.
import { describe, expect, it } from 'vitest';
import { runCounters } from '../../src/report/counters.ts';
import { type CostFact, type RunFacts, computeFacts } from '../../src/report/facts.ts';
import { renderReport } from '../../src/report/render.ts';
import { costWords, discordText, shortReport } from '../../src/report/short.ts';
import { REPORTER_INSTRUCTIONS } from '../../src/roles/reporter.ts';
import { hhmmIn } from '../../src/report/when.ts';

const RUN = 'test/fixtures/run4-test';
const FILE = 'src/middleware/logger/index.ts';

function facts(): RunFacts {
  return computeFacts(RUN);
}

describe("Run 4's test run: the lines its report got wrong", () => {
  it('1. keeps each hand-back with its own reason: at 19:44 task A changed nothing, at 19:45 it changed the source file', () => {
    const all = facts();
    const [handback] = all.files[0]?.handbacks ?? [];
    expect(handback).toMatchObject({
      task: 'A',
      count: 2,
      backs: [
        { check: 'only allowed files changed', detail: 'task A changed nothing' },
        { check: 'only allowed files changed', detail: `task A may change test files only, not ${FILE}` },
      ],
    });
    expect(handback?.backs.map((back) => hhmmIn(new Date(back.at), 'Asia/Kolkata'))).toEqual(['19:44', '19:45']);
    // Each hand-back on a line of its own, with its own time and reason, never one reason for both.
    const report = renderReport(all);
    expect(report).toContain(
      `- 19:44\u201319:45 The Prover sent task A on ${FILE} back to the Writer 2 times; not fixed in this run.\n` +
        `    - 19:44 \u201conly allowed files changed\u201d: task A changed nothing\n` +
        `    - 19:45 \u201conly allowed files changed\u201d: task A may change test files only, not ${FILE}\n`,
    );
    expect(report).not.toMatch(/2 times for changing nothing/);
  });

  it("1. tells the Reporter to give a reason only as the facts give it, for that same event", () => {
    expect(REPORTER_INSTRUCTIONS).toContain('Give a reason only as the facts give it, for that same event: one reason covers several events only when the facts give each of them that reason');
  });

  it("2. says the gave-up line as one sentence: which task, which file, after how many Writer runs, and the Prover's reason", () => {
    const report = renderReport(facts());
    expect(report).toContain(
      `- 19:46 The Prover gave up on task A (the tests) for ${FILE} after 3 Writer runs: the diff guard failed because task A changed nothing in ${FILE} and no test was added. Add a test that checks behaviour through inputs and outputs, or hand the mutants to a person with their file:line:column; not fixed: the Scout can plan it again next run.`,
    );
    expect(report).not.toContain('could not prove The diff guard');
  });

  it('3. reads from Tirion itself which provider each Writer run used, and words every cost line from it', () => {
    const all = facts();
    expect(all.cost).toMatchObject({ writerRuns: 3, agentsOn: 'claude_code', tirionOn: { claude_code: 3 } });
    const short = shortReport(all);
    const said = '$0.51, all of it estimates: Tirion and the agents ran on our Team plan';
    // The short version, Discord and the email share the footer; the board shows it and its own cost counter.
    expect(short.footer.cost).toBe(said);
    expect(discordText(short)).toContain(`cost ${said}`);
    expect(runCounters(all).find((counter) => counter.key === 'cost')).toEqual({ key: 'cost', value: '$0.51', label: 'cost', note: 'all of it estimates: Tirion and the agents ran on our Team plan' });
    const report = renderReport(all);
    expect(report).toContain(`cost ${said}</sub>`);
    expect(report).toContain(
      "Tirion's own savings: $0.40. All of it is estimates: Tirion and the agents ran on our Team plan (Tirion on its Claude Code provider, the agents through Claude Code).",
    );
    expect(report).not.toMatch(/\bcharge/i);
  });

  it("3. words the cost so it is true either way when Tirion's runs do not say their provider, or name another", () => {
    const { cost } = facts();
    expect(costWords({ ...cost, tirionOn: { '': 3 } })?.short).toBe(", all of it estimates: the agents ran on our Team plan, and Tirion's runs did not say which provider they used");
    expect(costWords({ ...cost, tirionOn: { claude_code: 2, '': 1 } })?.short).toBe(", all of it estimates: the agents ran on our Team plan, and Tirion's runs did not say which provider they used");
    expect(costWords({ ...cost, tirionOn: { anthropic: 3 } })?.short).toBe(": the agents' part is an estimate (they ran on our Team plan), and Tirion ran on its anthropic provider");
    // The agents on Anthropic's API: no agentsOn.
    const onTheApi: CostFact = { tirionUsd: cost.tirionUsd, writerRuns: cost.writerRuns, agentUsd: cost.agentUsd, agentCalls: cost.agentCalls, totalUsd: cost.totalUsd, tirionOn: { claude_code: 3 } };
    expect(costWords(onTheApi)?.short).toBe(": Tirion's part is an estimate (it ran on our Team plan)");
    expect(costWords({ ...onTheApi, tirionOn: { anthropic: 3 } })).toBeUndefined();
  });
});
