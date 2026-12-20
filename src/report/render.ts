// The morning report in its three formats, all from one set of facts (docs/morning-report.md): the full markdown
// report (runs/<run>/morning-report.md), the short Discord message (at most 15 lines) and the voice note's script (at
// most about 30 seconds). Every number comes from the facts; the Reporter agent's words (src/roles/reporter.ts), when
// they pass the number check, replace only the plain facts-only sentences.
import { durationText, hhmm } from '../workflow/clock.ts';
import { type FileFact, type HourFact, type MutantNote, REVIEW_MINUTES, type RunFacts } from './facts.ts';

/** The words the Reporter writes around the facts. Every number in them must be one of the facts. */
export interface ReporterWords {
  /** One sentence in the crew's voice with the three numbers and how long the run ran. */
  readonly headline: string;
  /** One sentence before the list of what went wrong. */
  readonly wentWrong?: string;
  /** One sentence before what needs a person. */
  readonly needsYou?: string;
  readonly suggestions?: readonly string[];
  /** One closing line. */
  readonly signoff?: string;
}

export const DISCORD_MAX_LINES = 15;
/** About 30 seconds at macOS `say`'s pace. */
export const VOICE_MAX_WORDS = 75;

const KIND_WORDS: Readonly<Record<RunFacts['kind'], string>> = {
  night: 'a night',
  test_run: 'a short test run (--only), not a night',
  practice: 'practice mode',
  dry_run: 'a dry run',
};

function plural(count: number, word: string, many = `${word}s`): string {
  return `${String(count)} ${count === 1 ? word : many}`;
}

function money(value: number): string {
  return `$${value.toFixed(2)}`;
}

function time(iso: string): string {
  return hhmm(new Date(iso));
}

function sha(value: string): string {
  return value.slice(0, 7);
}

function repoName(repo: string): string {
  return repo.replace(/^github\.com\//, '');
}

function prRef(file: FileFact): string {
  const number = `#${String(file.prNumber ?? '?')}`;
  return file.prUrl === undefined ? number : `[${number}](${file.prUrl})`;
}

/** The three numbers and how long the run ran, in plain words. */
export function factsOnlyWords(facts: RunFacts): ReporterWords {
  const how = facts.kind === 'night' ? 'without anyone touching me' : `(${KIND_WORDS[facts.kind]})`;
  const opening = facts.fixedIssues === 0 && facts.refusedFiles > 0 ? 'Good morning. Not my best run:' : 'Good morning.';
  return {
    headline:
      `${opening} I planted ${plural(facts.planted, 'bug')} in your code, fixed ${plural(facts.fixedIssues, 'SonarQube issue')}, ` +
      `and refused to touch ${plural(facts.refusedFiles, 'file')}. I worked ${durationText(facts.ranMs)} ${how}.`,
    suggestions: suggestionsOf(facts),
  };
}

/** Repair suggestions, in their own section, from the facts alone. */
export function suggestionsOf(facts: RunFacts): string[] {
  const found: string[] = [];
  const agentDown = facts.problems.find((problem) => problem.text.startsWith('the Prover agent could not run'));
  if (agentDown !== undefined) found.push(`Get the Prover agent running again: without it the hand-backs carry the code's bare check results (${agentDown.text.split(': ').slice(1).join(': ')}).`);
  const waiting = facts.files.filter((file) => openWaiting(file).length > 0);
  if (waiting.length > 0) {
    found.push(`Decide on the mutants in the approval inbox (npm run approve -- <id> --reason "\u2026"): until then the Scout skips ${waiting.map((file) => file.file).join(', ')}.`);
  }
  const spot = facts.survey?.weakest[0];
  if (spot !== undefined) found.push(`Write tests for ${spot.functionName} in ${spot.file}: ${plural(spot.notCaught, 'planted bug')} there went unnoticed.`);
  if ((facts.survey?.failed ?? 0) > 0) found.push('Look at why Stryker failed on some survey files: survey.md keeps the last lines of each failure.');
  return found;
}

function openWaiting(file: FileFact): MutantNote[] {
  return file.waiting.filter((note) => note.decision?.status !== 'approved');
}

function decisionText(note: MutantNote): string {
  const decision = note.decision;
  if (decision === undefined) return '';
  if (decision.status === 'approved') {
    const when = decision.decidedAt === undefined ? '' : `, ${decision.decidedAt.slice(0, 10)} ${time(decision.decidedAt)}`;
    return ` \u2014 approved by a person (${decision.reviewer ?? 'unnamed'}${when}): \u201c${decision.reason ?? 'no reason given'}\u201d`;
  }
  return decision.status === 'pending' ? ' \u2014 still waits in the inbox' : ` \u2014 ${decision.status} in the inbox`;
}

function mutantLine(note: MutantNote): string {
  const why = note.proverWhy === undefined ? (note.noReason ?? 'the Prover agent gave no reason') : `the Prover: ${note.proverWhy}`;
  return `  - \`${note.description}\` \u2014 ${why}${decisionText(note)}`;
}

function proofText(file: FileFact): string {
  const parts: string[] = [];
  if (file.before !== undefined) parts.push(`before: the tests caught ${String(file.before.caught)} of ${String(file.before.total)} planted bugs`);
  if (file.afterTests !== undefined) {
    const approved = file.approved.length > 0 ? ` (${String(file.approved.length)} more approved by a person, below)` : '';
    parts.push(`after the Writer's tests: ${String(file.afterTests.caught)} of ${String(file.afterTests.total)}${approved}`);
  }
  if (file.afterFix !== undefined) parts.push(`after the fix: ${String(file.afterFix.caught)} of ${String(file.afterFix.total)} on the changed lines`);
  for (const check of file.checks) {
    parts.push(`Prover task ${check.task}: ${String(check.passed)} checks passed, ${String(check.failed)} failed, ${String(check.skipped)} skipped`);
  }
  return parts.join('; ');
}

function gateText(file: FileFact): string {
  const gate = file.gate;
  if (gate === undefined) return 'gate: not read';
  const checks = file.prUrl === undefined ? '' : ` ([checks](${file.prUrl}/checks))`;
  return `gate ${gate.state.toUpperCase()} (SonarQube ${gate.gate}, ${plural(gate.issues, 'open issue')}) at \`${sha(gate.sha)}\`${checks}`;
}

function doneLines(facts: RunFacts): string[] {
  const prs = facts.files.filter((file) => file.prNumber !== undefined);
  if (prs.length === 0) return ['No pull requests this run.'];
  const lines: string[] = [];
  for (const file of prs) {
    const issues = Math.max(file.issueKeys.length - file.notFixed, 0);
    const commits = file.commits.map((commit) => `${commit.task === 'A' ? 'tests' : 'fix'} \`${sha(commit.sha)}\``).join(', ');
    lines.push(
      `- ${prRef(file)} \`${file.file}\` (${repoName(file.repo)}): fixes ${plural(issues, 'SonarQube issue')} (${file.issueKeys.join(', ')}); ` +
        `${file.status === 'pr_ready' ? 'green' : file.status}; ${gateText(file)}; commits ${commits || 'none'}.`,
      `  - Proof: ${proofText(file) || 'no Break recorded'}.`,
    );
    if (file.approved.length > 0) {
      lines.push(`  - ${plural(file.approved.length, 'mutant')} the tests cannot catch, counted only because a person approved ${file.approved.length === 1 ? 'it' : 'them'}:`);
      for (const note of file.approved) lines.push(`  ${mutantLine(note)}`);
    }
  }
  return lines;
}

function problemLine(problem: RunFacts['problems'][number]): string {
  if (problem.count === 1) return `- ${time(problem.first)} ${problem.text}`;
  return `- ${problem.text} (${plural(problem.count, 'time')}, first ${time(problem.first)}, last ${time(problem.last)})`;
}

function agentCell(hour: HourFact): string {
  const scout = hour.agentCalls.scout ?? 0;
  const prover = hour.agentCalls.prover ?? 0;
  const reporter = hour.agentCalls.reporter ?? 0;
  return `${String(scout)} \u00b7 ${String(prover)} \u00b7 ${String(reporter)}`;
}

function hourRows(facts: RunFacts): string[] {
  const rows = [
    '| Hour | Tirion runs | Tirion min | SonarQube issues read | rules read | gates read | gates passed | Omega agent calls (Scout \u00b7 Prover \u00b7 Reporter) | Stryker mutants | Note |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const hour of facts.hours) {
    const note = hour.idle ? (hour.watchChecks > 0 ? `idle: only ${plural(hour.watchChecks, 'watch check')}` : '**idle: nothing ran**') : '';
    rows.push(
      `| ${hour.hour} | ${String(hour.tirionRuns)} | ${String(hour.tirionMinutes)} | ${String(hour.issuesRead)} | ${String(hour.rulesRead)} | ${String(hour.gatesRead)} | ` +
        `${String(hour.gatesPassed)} | ${agentCell(hour)} | ${String(hour.mutantsPlanted)} | ${note} |`,
    );
  }
  return rows;
}

function surveyLines(facts: RunFacts): string[] {
  const survey = facts.survey;
  if (survey === undefined) return ['No survey ran in this run, so there is no new test-strength map.'];
  const lines = [
    `${plural(survey.filesMeasured, 'file')} measured so far, ${String(survey.mutants)} valid mutants, ${String(survey.caught)} caught: mutation score ${survey.score === null ? 'n/a' : `${String(survey.score)}%`}; ` +
      `${String(survey.notSurveyed)} ranked files not surveyed yet. The whole map is in [survey.md](survey.md).`,
    '',
    'The five weakest spots (the functions with the most planted bugs no test caught):',
    '',
    '| # | Function | File | Not caught | Its score | File score |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  survey.weakest.forEach((spot, index) => {
    const own = spot.score === undefined ? 'not kept' : `${String(spot.score)}%`;
    lines.push(`| ${String(index + 1)} | \`${spot.functionName}\` | ${repoName(spot.repo)}: ${spot.file} | ${String(spot.notCaught)} | ${own} | ${String(spot.fileScore)}% |`);
  });
  if (survey.bugOfTheNight !== undefined) {
    const bug = survey.bugOfTheNight;
    lines.push('', `**Bug of the night:** \`${bug.example}\`: it slipped past the best-tested file of the map, ${bug.file} (${String(bug.fileScore)}%).`);
  }
  return lines;
}

function needsYouLines(facts: RunFacts): string[] {
  const lines: string[] = [];
  const prs = facts.files.filter((file) => file.prNumber !== undefined && (file.status === 'pr_ready' || file.status === 'gate_pending'));
  if (prs.length > 0) {
    lines.push(`- Review and merge ${prs.map(prRef).join(', ')} (about ${String(REVIEW_MINUTES.pullRequest)} min each); the crew never merges.`);
  }
  for (const file of facts.files) {
    const open = openWaiting(file);
    if (file.waiting.length === 0) continue;
    const head =
      open.length > 0
        ? `\`${file.file}\` (${repoName(file.repo)}): waiting for you: approve ${plural(open.length, 'mutant')} (npm run approve), about ${String(REVIEW_MINUTES.mutant)} min each. The tests cannot catch them; this is why, mutant by mutant:`
        : `\`${file.file}\` (${repoName(file.repo)}): its ${plural(file.waiting.length, 'mutant')} waited for you; since then a person decided:`;
    lines.push(`- ${head}`, ...file.waiting.map(mutantLine));
  }
  for (const file of facts.files.filter((item) => ['gave_up', 'refused', 'stopped', 'unfinished'].includes(item.status))) {
    lines.push(`- \`${file.file}\` (${repoName(file.repo)}) ${file.status.replace('_', ' ')}: ${file.reason ?? 'no reason recorded'} (about ${String(REVIEW_MINUTES.file)} min to look at).`);
  }
  if (lines.length === 0) return ['Nothing. Have a coffee.'];
  return [`About ${String(facts.needsYouMinutes)} minutes in all:`, '', ...lines];
}

function costLines(facts: RunFacts): string[] {
  const { cost } = facts;
  const agents = Object.entries(cost.agentUsd).map(([agent, value]) => `${agent} ${money(value)} (${plural(cost.agentCalls[agent] ?? 0, 'call')})`);
  return [
    `- Tirion: ${money(cost.tirionUsd)} for ${plural(cost.writerRuns, 'Writer run')} (its own reported cost).`,
    `- Omega agents: ${agents.length === 0 ? 'no model calls' : agents.join(', ')}.`,
    `- In all: ${money(cost.totalUsd)}.`,
    `- Tirion's own savings: ${cost.savingsUsd === undefined ? 'not reported' : money(cost.savingsUsd)}.`,
  ];
}

function timeLines(facts: RunFacts): string[] {
  const gapFrom = facts.longestGapFrom === undefined || facts.longestGapMs < 60_000 ? '' : ` (from ${time(facts.longestGapFrom)})`;
  const down = facts.downMs >= 60_000 ? ` It was down ${durationText(facts.downMs)} between a crash and the restart.` : '';
  return [
    `Ran ${durationText(facts.ranMs)} unattended, ${time(facts.startedAt)} to ${time(facts.endedAt)}; active ${durationText(facts.activeMs)}; ` +
      `longest quiet gap ${durationText(facts.longestGapMs)}${gapFrom}. Taken from the log's own timestamps.${down}`,
  ];
}

function intro(text: string | undefined): string[] {
  return text === undefined || text.trim() === '' ? [] : [text.trim(), ''];
}

/** The full morning report. */
export function renderReport(facts: RunFacts, words: ReporterWords = factsOnlyWords(facts)): string {
  const commit = facts.crewCommit === undefined ? '' : `, graveyard-shift ${facts.crewCommit}`;
  const suggestions = words.suggestions ?? suggestionsOf(facts);
  const lines = [
    `# Morning report: ${facts.run}`,
    '',
    `> ${words.headline}`,
    '',
    `${KIND_WORDS[facts.kind]} on ${facts.repos.map(repoName).join(', ') || 'no repo'}${commit}; ${time(facts.startedAt)} to ${time(facts.endedAt)}.`,
    '',
    '## \u26a0\ufe0f What went wrong',
    '',
    ...(facts.problems.length === 0 ? ['Nothing went wrong that the records show.'] : [...intro(words.wentWrong), ...facts.problems.map(problemLine)]),
    '',
    '## \u2705 What was done',
    '',
    ...doneLines(facts),
    '',
    '## \ud83d\udd50 The run, hour by hour',
    '',
    'From events.jsonl. Issues read: SonarQube issue searches by the Scout, by Tirion (search_sonar_issues_in_projects) and with each gate read; rules read: Tirion\u2019s show_rule calls.',
    '',
    ...hourRows(facts),
    '',
    '## \ud83e\uddea The test-strength map',
    '',
    ...surveyLines(facts),
    '',
    '## \ud83d\ude4b Needs you',
    '',
    ...intro(words.needsYou),
    ...needsYouLines(facts),
    '',
    '## \ud83d\udca1 Suggestions',
    '',
    ...(suggestions.length === 0 ? ['None tonight.'] : suggestions.map((item) => `- ${item}`)),
    '',
    '## \ud83d\udcb8 Cost',
    '',
    ...costLines(facts),
    '',
    '## \u23f1\ufe0f Time',
    '',
    ...timeLines(facts),
    ...(words.signoff === undefined ? [] : ['', `_${words.signoff}_`]),
    '',
  ];
  return lines.join('\n');
}

/** The Discord message: the headline, what went wrong, the pull requests and what needs a person, in 15 lines. */
export function renderDiscord(facts: RunFacts, words: ReporterWords = factsOnlyWords(facts)): string {
  const lines: string[] = [`**${facts.run}** \u2014 ${words.headline}`];
  const wrong = facts.problems.length;
  if (wrong > 0) lines.push(`\u26a0\ufe0f ${plural(wrong, 'thing')} went wrong; first: ${facts.problems[0]?.text.slice(0, 160) ?? ''}`);
  for (const file of facts.files.filter((item) => item.prNumber !== undefined)) {
    lines.push(`\u2705 #${String(file.prNumber)} ${file.file}: gate ${file.gate?.state ?? 'not read'} at ${sha(file.gate?.sha ?? '')} ${file.prUrl ?? ''}`.trim());
  }
  for (const file of facts.files) {
    const open = openWaiting(file).length;
    if (open > 0) lines.push(`\ud83d\ude4b ${file.file}: waiting for you: approve ${plural(open, 'mutant')} (npm run approve)`);
  }
  lines.push(`\ud83d\udcb8 ${money(facts.cost.totalUsd)}; Tirion saved ${facts.cost.savingsUsd === undefined ? 'n/a' : money(facts.cost.savingsUsd)}`);
  lines.push(`\u23f1\ufe0f active ${durationText(facts.activeMs)} of ${durationText(facts.ranMs)}; longest quiet gap ${durationText(facts.longestGapMs)}`);
  if (lines.length > DISCORD_MAX_LINES) {
    const kept = lines.slice(0, DISCORD_MAX_LINES - 1);
    kept.push(`\u2026 and ${plural(lines.length - kept.length, 'more line')} in morning-report.md`);
    return kept.join('\n');
  }
  return lines.join('\n');
}

/** The voice note's script: the headline and "Needs you", short enough for about 30 seconds. */
export function voiceScript(facts: RunFacts, words: ReporterWords = factsOnlyWords(facts)): string {
  const prs = facts.files.filter((file) => file.prNumber !== undefined && file.status === 'pr_ready').length;
  const mutants = facts.files.reduce((sum, file) => sum + openWaiting(file).length, 0);
  const needs: string[] = [];
  if (prs > 0) needs.push(`${plural(prs, 'pull request')} to review`);
  if (mutants > 0) needs.push(`${plural(mutants, 'mutant')} to decide on`);
  const tail = needs.length === 0 ? 'Nothing needs you.' : `Needs you: ${needs.join(' and ')}.`;
  const spoken = `${words.headline.replaceAll(/[`*_]/g, '')} ${tail}`.split(/\s+/);
  return spoken.length <= VOICE_MAX_WORDS ? spoken.join(' ') : `${spoken.slice(0, VOICE_MAX_WORDS).join(' ')}\u2026`;
}
