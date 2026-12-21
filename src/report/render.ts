// The morning report in its three formats, all from one set of facts (docs/morning-report.md): the full markdown
// report (runs/<run>/morning-report.md), the short Discord message (at most 15 lines, also saved as
// morning-report-short.md) and the voice note's script (at most about 30 seconds). Every number comes from the facts;
// the Reporter agent's words (src/roles/reporter.ts), when they pass the number check, replace only the plain
// facts-only sentences. The page is for a busy person: the headline and a summary of at most 6 lines come first, plain
// words throughout, and the long lists (each planted bug, each raw message, each issue) wait inside <details> blocks.
import { durationText, hhmm } from '../workflow/clock.ts';
import { FACT_PART_WORDS, type FactPart, type FileFact, type HourFact, type MutantNote, type Problem, type RestartFact, type RunFacts, whyOf } from './facts.ts';
import { spanText } from './when.ts';

/** The words the Reporter writes around the facts. Every number in them must be one of the facts. */
export interface ReporterWords {
  /** One sentence in the crew's voice: what was fixed and what needs a person. */
  readonly headline: string;
  /** One sentence before the list of what went wrong. */
  readonly wentWrong?: string;
  readonly suggestions?: readonly string[];
  /** One closing line. */
  readonly signoff?: string;
}

export const DISCORD_MAX_LINES = 15;
/** About 30 seconds at macOS `say`'s pace. */
export const VOICE_MAX_WORDS = 75;
export const SUMMARY_MAX_LINES = 6;
/** "Planted bugs", explained once in plain words. */
export const PLANTED_BUGS = 'Planted bugs are small deliberate bugs Stryker plants in a copy of the code, to see whether the tests notice.';
/** Nothing schedules runs: a person starts each one (docs/design.md, "Commands"). */
export const NEXT_RUN = 'Next run: none is scheduled; it starts when a person runs `npm run shift`.';
/** Raw messages shown for one problem; night.log has the rest. */
const MAX_RAW_PER_PROBLEM = 3;
/** Longest piece of code quoted outside the details. */
const MAX_CODE_CHARS = 60;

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

/** ` (owner/repo)`, or nothing when the records name no repo. */
function inRepo(repo: string): string {
  return repo === '' ? '' : ` (${repoName(repo)})`;
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** `a`, `a and b`, `a, b and c`. */
function listText(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`;
}

function clip(text: string, max = MAX_CODE_CHARS): string {
  return text.length > max ? `${text.slice(0, max - 1)}\u2026` : text;
}

/** Raw text inside the details: no HTML, no stray markdown. */
function escapeRaw(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll(/([\\`*_[\]|])/g, String.raw`\$1`);
}

function details(summary: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : ['', `<details><summary>${summary}</summary>`, '', ...lines, '', '</details>'];
}

/** The parts among `parts` the facts could not work out, said in one line with why; undefined when there are none. */
function unknownLine(facts: RunFacts, parts: readonly FactPart[]): string | undefined {
  const missing = parts.flatMap((part) => {
    const why = facts.unknown?.[part];
    return why === undefined ? [] : [`${FACT_PART_WORDS[part]} (${escapeRaw(why)})`];
  });
  return missing.length === 0 ? undefined : `Could not work out ${listText(missing)}; [night.log](night.log) has the run's own lines.`;
}

/**
 * One section's lines: one line instead when a part of the facts it needs could not be worked out, or when writing it
 * throws, so the rest of the report still stands.
 */
function section(facts: RunFacts, parts: readonly FactPart[], lines: () => string[]): string[] {
  const unknown = unknownLine(facts, parts);
  if (unknown !== undefined) return [unknown];
  try {
    return lines();
  } catch (error) {
    return [`Could not write this section: ${escapeRaw(whyOf(error))}.`];
  }
}

function prRef(file: FileFact): string {
  const number = `#${String(file.prNumber ?? '?')}`;
  return file.prUrl === undefined ? number : `[${number}](${file.prUrl})`;
}

function openWaiting(file: FileFact): MutantNote[] {
  return file.waiting.filter((note) => note.decision?.status !== 'approved');
}

function runTitle(facts: RunFacts): string {
  if (facts.kind === 'test_run') return 'A short test run (--only)';
  if (facts.kind === 'practice') return 'A practice run';
  if (facts.kind === 'dry_run') return 'A dry run';
  return facts.runWord === 'night' ? 'A night' : 'A run';
}

/** The headline in plain words: what was fixed and what needs a person. */
export function factsOnlyWords(facts: RunFacts): ReporterWords {
  const opening = facts.runWord === 'night' ? 'Good morning. ' : '';
  if (facts.unknown?.files !== undefined) {
    // No counts from files that could not be read: they would say "nothing fixed" when that is not known.
    return { headline: `${opening}I could not work out what this ${facts.runWord} fixed or what needs you: the report says why below.`, suggestions: safeSuggestions(facts) };
  }
  const rough = facts.fixedIssues === 0 && facts.refusedFiles > 0 ? `Not my best ${facts.runWord}: ` : '';
  const prs = facts.pullRequests === 0 ? '' : ` in ${plural(facts.pullRequests, 'pull request')}`;
  const fixed = facts.fixedIssues === 0 ? `I fixed no SonarQube issues this ${facts.runWord}` : `I fixed ${plural(facts.fixedIssues, 'SonarQube issue')}${prs}`;
  const needs =
    facts.needsYouItems === 0
      ? 'nothing needs you'
      : `${plural(facts.needsYouItems, 'thing')} ${facts.needsYouItems === 1 ? 'needs' : 'need'} you, about ${String(facts.needsYouMinutes)} minutes`;
  return { headline: `${opening}${rough}${fixed}, and ${needs}.`, suggestions: safeSuggestions(facts) };
}

/** The suggestions, or none when working them out throws (the sections say what could not be worked out). */
function safeSuggestions(facts: RunFacts): string[] {
  try {
    return suggestionsOf(facts);
  } catch {
    return [];
  }
}

/** Repair suggestions, in their own section, from the facts alone. */
export function suggestionsOf(facts: RunFacts): string[] {
  const found: string[] = [];
  if (facts.problems.some((problem) => problem.kind === 'prover_agent')) {
    found.push("Get the Prover agent running again: without it the hand-backs carry only the code's own check results (its error is under What went wrong).");
  }
  const waiting = facts.files.filter((file) => openWaiting(file).length > 0);
  if (waiting.length > 0) {
    found.push(`Decide on the planted bugs in the approval inbox (npm run approve -- <id> --reason "\u2026"): until then the Scout skips ${waiting.map((file) => file.file).join(', ')}.`);
  }
  const spot = facts.survey?.weakest[0];
  if (spot !== undefined) found.push(`Write tests for ${spot.functionName} in ${spot.file}: ${plural(spot.notCaught, 'planted bug')} there went unnoticed.`);
  if ((facts.survey?.failed ?? 0) > 0) found.push('Look at why Stryker failed on some survey files: survey.md keeps the last lines of each failure.');
  return found;
}

// ---- the summary ---------------------------------------------------------------------------------------------------

function restartText(restart: RestartFact): string {
  if (restart.stoppedAt === undefined) return `${time(restart.pickedUpAt)} started over (an earlier start had left nothing to pick up)`;
  const from = restart.step === undefined ? 'from the beginning' : `from step ${String(restart.step)} of ${String(restart.steps)}`;
  return `${time(restart.stoppedAt)} stopped, ${time(restart.pickedUpAt)} picked up again ${from}`;
}

/** At most 6 lines under the headline: fixed, the gate, the tests, what needs you, the time worked, the restarts. */
export function summaryLines(facts: RunFacts): string[] {
  const lines: string[] = [];
  if (facts.pullRequests === 0 && facts.fixedIssues === 0) lines.push(`Fixed: nothing this ${facts.runWord}, so no pull requests.`);
  else if (facts.pullRequests === 0) {
    const why = facts.kind === 'practice' ? 'practice mode opens none' : 'none was opened';
    lines.push(`Fixed ${plural(facts.fixedIssues, 'SonarQube issue')}, with no pull requests (${why}).`);
  } else {
    lines.push(
      `Fixed ${plural(facts.fixedIssues, 'SonarQube issue')} in ${plural(facts.pullRequests, 'pull request')}.`,
      `SonarQube quality gate: Passed on ${String(facts.gatesPassed)} of ${plural(facts.pullRequests, 'pull request')}.`,
    );
  }
  const before = facts.testsBefore;
  const after = facts.testsAfter;
  if (before !== undefined && after !== undefined) {
    const afterText = after.total === before.total ? String(after.caught) : `${String(after.caught)} of ${String(after.total)}`;
    lines.push(`Tests: caught ${String(before.caught)} of ${String(before.total)} planted bugs before, ${afterText} after.`);
  }
  lines.push(facts.needsYouItems === 0 ? 'Needs you: nothing.' : `Needs you: ${plural(facts.needsYouItems, 'thing')}, about ${String(facts.needsYouMinutes)} minutes.`);
  lines.push(`Ran ${durationText(facts.ranMs)}; Tirion, SonarQube and the Omega agents all worked in ${String(facts.hoursAllWorked)} of ${plural(facts.hours.length, 'hour')}.`);
  lines.push(facts.restarts.length === 0 ? 'No restarts.' : `Restarts: ${facts.restarts.map(restartText).join('; ')}.`);
  return lines.slice(0, SUMMARY_MAX_LINES);
}

// ---- what went wrong -----------------------------------------------------------------------------------------------

function whenText(problem: Problem): string {
  return problem.first === problem.last ? time(problem.first) : `${time(problem.first)}\u2013${time(problem.last)}`;
}

/** One sentence: what happened, what it cost, whether it is fixed. */
export function problemLine(problem: Problem): string {
  return `- **${whenText(problem)}** ${capital(problem.text)}; it cost ${problem.cost}; ${problem.outcome}.`;
}

function wentWrongLines(facts: RunFacts, words: ReporterWords): string[] {
  if (facts.problems.length === 0) return ['Nothing went wrong that the records show.'];
  const raw = facts.problems
    .filter((problem) => problem.details.length > 0)
    .flatMap((problem) => {
      const shown = problem.details.slice(0, MAX_RAW_PER_PROBLEM).map((line) => `  - ${escapeRaw(line)}`);
      const more = problem.details.length - shown.length;
      return [`- ${escapeRaw(capital(problem.text))}:`, ...shown, ...(more > 0 ? [`  - … and ${String(more)} more like these ([night.log](night.log) has every line)`] : [])];
    });
  return [...intro(words.wentWrong), ...facts.problems.map(problemLine), ...details('The raw messages', raw)];
}

// ---- what was done -------------------------------------------------------------------------------------------------

function rulesText(file: FileFact): string {
  return file.rules.map((rule) => `\u201c${rule.name}\u201d \u00d7${String(rule.count)}`).join(', ');
}

function proofText(file: FileFact): string {
  const parts: string[] = [];
  const { before, afterTests, afterFix } = file;
  if (before !== undefined) parts.push(`the tests caught ${String(before.caught)} of ${String(before.total)} planted bugs before`);
  if (afterTests !== undefined) {
    const approved = file.approved.length > 0 ? ` (and ${String(file.approved.length)} more count because a person approved them)` : '';
    parts.push(`${String(afterTests.caught)} of ${String(afterTests.total)} after the Writer's tests${approved}`);
  }
  if (afterFix !== undefined) parts.push(`${String(afterFix.caught)} of ${String(afterFix.total)} on the changed lines after the fix`);
  if (file.checks.length > 0) {
    const failed = file.checks.reduce((sum, check) => sum + check.failed, 0);
    parts.push(failed === 0 ? "the Prover's checks all passed" : `the Prover's last checks: ${plural(failed, 'failed')}`);
  }
  return parts.join('; ');
}

function gateText(file: FileFact): string {
  const gate = file.gate;
  if (gate === undefined) return 'SonarQube quality gate: not read';
  const state = gate.state === 'passed' ? 'Passed' : gate.state === 'failed' ? 'Failed' : `not finished (${gate.state})`;
  const links = [file.sonarUrl === undefined ? '' : `[SonarQube](${file.sonarUrl})`, file.prUrl === undefined ? '' : `[checks](${file.prUrl}/checks)`].filter((link) => link !== '');
  return `SonarQube quality gate: ${state} at \`${sha(gate.sha)}\`, ${plural(gate.issues, 'open issue')}${links.length === 0 ? '' : ` (${links.join(', ')})`}`;
}

function decisionText(note: MutantNote): string {
  const decision = note.decision;
  if (decision === undefined) return '';
  if (decision.status === 'approved') {
    const when = decision.decidedAt === undefined ? '' : `, ${decision.decidedAt.slice(0, 10)} ${time(decision.decidedAt)}`;
    return `approved by a person (${decision.reviewer ?? 'unnamed'}${when}): \u201c${decision.reason ?? 'no reason given'}\u201d`;
  }
  return decision.status === 'pending' ? 'still waits in the inbox' : `${decision.status} in the inbox`;
}

function proverText(note: MutantNote): string {
  return note.proverWhy === undefined ? (note.noReason ?? 'the Prover agent gave no reason') : `the Prover: ${note.proverWhy}`;
}

function mutantLine(note: MutantNote): string {
  const decided = decisionText(note);
  return `- \`${note.description}\` \u2014 ${escapeRaw(proverText(note))}${decided === '' ? '' : ` \u2014 ${escapeRaw(decided)}`}`;
}

/** The reason the mutants share, when they all share one: said once instead of once per mutant. */
function sharedReason(notes: readonly MutantNote[]): { prover: string; decided: string } | undefined {
  const [first] = notes;
  if (first === undefined) return undefined;
  const prover = proverText(first);
  const decided = decisionText(first);
  return notes.every((note) => proverText(note) === prover && decisionText(note) === decided) ? { prover, decided } : undefined;
}

function approvedLines(file: FileFact): string[] {
  if (file.approved.length === 0) return [];
  const shared = sharedReason(file.approved);
  const head = `${plural(file.approved.length, 'planted bug')} the tests cannot reach count as caught, because a person approved ${file.approved.length === 1 ? 'it' : 'them'}`;
  const why = shared === undefined ? ': the reasons are in the details below.' : `: ${shared.decided === '' ? 'no decision recorded' : shared.decided}. ${capital(shared.prover)}`;
  return [`  - ${head}${why}`];
}

function doneLines(facts: RunFacts): string[] {
  const prs = facts.files.filter((file) => file.prNumber !== undefined);
  if (prs.length === 0) return [`No pull requests this ${facts.runWord}.`];
  const lines: string[] = [];
  const lists: string[] = [];
  for (const file of prs) {
    const issues = Math.max(file.issueKeys.length - file.notFixed, 0);
    const rules = rulesText(file);
    const pending = file.status === 'pr_ready' || file.status === 'fixed' ? '' : ` (${file.status.replace('_', ' ')})`;
    lines.push(
      `- ${prRef(file)} \`${file.file}\`${inRepo(file.repo)}${pending}: fixed ${plural(issues, 'SonarQube issue')}${rules === '' ? '' : `: ${rules}`}.`,
      `  - Proof: ${proofText(file) || 'no planted bugs recorded'}.`,
      `  - ${gateText(file)}.`,
      ...approvedLines(file),
    );
    const shared = sharedReason(file.approved) !== undefined;
    const approved = file.approved.map((note) => (shared ? `- \`${note.description}\`` : mutantLine(note)));
    lists.push(...details(`The ${plural(file.approved.length, 'approved planted bug')} in ${file.file}`, approved));
    const commits = file.commits.map((commit) => `- ${commit.task === 'A' ? 'tests' : 'fix'}: \`${sha(commit.sha)}\``);
    const issueLines = file.issues.map((issue) => `- ${issue.line === undefined ? '' : `line ${String(issue.line)}: `}${escapeRaw(issue.message)}`);
    lists.push(...details(`The ${plural(issueLines.length, 'issue')} and ${plural(commits.length, 'commit')} of #${String(file.prNumber)}`, [...issueLines, ...commits]));
  }
  return [...lines, ...lists];
}

// ---- the run hour by hour ------------------------------------------------------------------------------------------

function agentCell(hour: HourFact): string {
  const scout = hour.agentCalls.scout ?? 0;
  const prover = hour.agentCalls.prover ?? 0;
  const reporter = hour.agentCalls.reporter ?? 0;
  return `${String(scout)} \u00b7 ${String(prover)} \u00b7 ${String(reporter)}`;
}

function hourLines(facts: RunFacts): string[] {
  const idle = facts.hours.filter((hour) => hour.idle).length;
  const rows = [
    '| Hour | Tirion runs | Tirion min | SonarQube issues read | rules read | gates read | gates passed | Omega agent calls (Scout \u00b7 Prover \u00b7 Reporter) | Planted bugs | Note |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const hour of facts.hours) {
    const note = hour.idle ? (hour.watchChecks > 0 ? `idle: only ${plural(hour.watchChecks, 'watch check')}` : '**idle: nothing ran**') : '';
    rows.push(
      `| ${hour.hour} | ${String(hour.tirionRuns)} | ${String(hour.tirionMinutes)} | ${String(hour.issuesRead)} | ${String(hour.rulesRead)} | ${String(hour.gatesRead)} | ` +
        `${String(hour.gatesPassed)} | ${agentCell(hour)} | ${String(hour.mutantsPlanted)} | ${note} |`,
    );
  }
  return [
    `Tirion, SonarQube and the Omega agents all worked in ${String(facts.hoursAllWorked)} of ${plural(facts.hours.length, 'hour')}${idle === 0 ? '' : `; nothing ran in ${plural(idle, 'hour')}`}. ` +
      'From events.jsonl: issues read are SonarQube issue searches (by the Scout, by Tirion and with each gate read), rules read are Tirion\u2019s show_rule calls.',
    ...details('The table', rows),
  ];
}

// ---- the test-strength map -----------------------------------------------------------------------------------------

/** A planted bug in plain words, without Stryker's mutator name: `in fn (file, line N), turning `a` into `b``. */
export function plainMutant(description: string): string | undefined {
  const head = /^(\S+):(\d+):\d+ (\S+) \w+: /.exec(description);
  const change = head === null ? '' : description.slice(head[0].length);
  const arrow = change.lastIndexOf(' \u2192 ');
  if (head === null || arrow < 0) return undefined;
  const [, file = '', line = '', fn = ''] = head;
  return `in \`${fn}\` (${file}, line ${line}), turning \`${clip(change.slice(0, arrow))}\` into \`${clip(change.slice(arrow + 3))}\``;
}

function surveyLines(facts: RunFacts): string[] {
  const survey = facts.survey;
  if (survey === undefined) return [`No survey ran in this ${facts.runWord}, so there is no new test-strength map.`];
  const lines = [
    `${plural(survey.filesMeasured, 'file')} measured so far: the tests caught ${String(survey.caught)} of ${String(survey.mutants)} planted bugs, a mutation score of ` +
      `${survey.score === null ? 'n/a' : `${String(survey.score)}%`}; ${String(survey.notSurveyed)} ranked files are not surveyed yet. The whole map is in [survey.md](survey.md).`,
  ];
  const [weakest] = survey.weakest;
  if (weakest !== undefined) lines.push('', `The weakest spot: \`${weakest.functionName}\` in ${weakest.file}, where ${plural(weakest.notCaught, 'planted bug')} went unnoticed.`);
  const bug = survey.bugOfTheNight;
  const plain = bug === undefined ? undefined : plainMutant(bug.example);
  if (bug !== undefined) {
    const what = plain ?? `\`${clip(bug.example)}\``;
    lines.push('', `**Bug of the ${facts.runWord}:** ${what} went unnoticed, in the best-tested file of the map (${String(bug.fileScore)}%).`);
  }
  const rows = ['| # | Function | File | Not caught | Its score | File score |', '| --- | --- | --- | --- | --- | --- |'];
  survey.weakest.forEach((spot, index) => {
    const own = spot.score === undefined ? 'not kept' : `${String(spot.score)}%`;
    rows.push(`| ${String(index + 1)} | \`${spot.functionName}\` | ${repoName(spot.repo)}: ${spot.file} | ${String(spot.notCaught)} | ${own} | ${String(spot.fileScore)}% |`);
  });
  const raw = bug === undefined ? [] : ['', `The bug of the ${facts.runWord}, as Stryker wrote it: \`${bug.example}\``];
  return [...lines, ...details(`The ${plural(survey.weakest.length, 'weakest spot')}`, survey.weakest.length === 0 ? [] : [...rows, ...raw])];
}

// ---- needs you -----------------------------------------------------------------------------------------------------

/** The pull requests a person reviews and merges. */
function reviewable(facts: RunFacts): FileFact[] {
  return facts.files.filter((file) => file.prNumber !== undefined && ['pr_ready', 'gate_pending', 'fixed'].includes(file.status));
}

/** The files the crew stopped on, for a person to look at. */
function toLookAt(facts: RunFacts): FileFact[] {
  return facts.files.filter((file) => ['gave_up', 'refused', 'stopped', 'unfinished'].includes(file.status));
}

function needsYouLines(facts: RunFacts): string[] {
  const lines: string[] = [];
  const lists: string[] = [];
  const prs = reviewable(facts);
  if (prs.length > 0) lines.push(`- Review and merge ${listText(prs.map(prRef))}; the crew never merges.`);
  for (const file of facts.files) {
    const open = openWaiting(file);
    if (open.length === 0) continue;
    const shared = sharedReason(open);
    const why = shared === undefined ? ' Each one\u2019s reason is in the details below.' : ` ${capital(shared.prover)}`;
    lines.push(`- \`${file.file}\`${inRepo(file.repo)}: approve or reject ${plural(open.length, 'planted bug')} the tests cannot catch (\`npm run approve\`).${why}`);
    lists.push(...details(`The ${plural(open.length, 'planted bug')} waiting in ${file.file}`, open.map((note) => (shared === undefined ? mutantLine(note) : `- \`${note.description}\``))));
  }
  const others = toLookAt(facts);
  for (const file of others) lines.push(`- \`${file.file}\`${inRepo(file.repo)} ${file.status.replace('_', ' ')}: look at why; the reason is in the details below.`);
  lists.push(...details('Why those files stopped', others.map((file) => `- ${file.file}: ${escapeRaw(file.reason ?? 'no reason recorded')}`)));
  const decided = facts.files.filter((file) => file.waiting.length > 0 && openWaiting(file).length === 0);
  for (const file of decided) {
    lists.push(...details(`Decided since the ${facts.runWord}: ${plural(file.waiting.length, 'planted bug')} in ${file.file}`, file.waiting.map(mutantLine)));
  }
  if (lines.length === 0) return ['Nothing. Have a coffee.', ...lists];
  // One count and one time, said once: no sentence of the Reporter's before it to say them again.
  return [`${capital(plural(facts.needsYouItems, 'thing'))}, about ${String(facts.needsYouMinutes)} minutes in all:`, '', ...lines, ...lists];
}

// ---- the footer ----------------------------------------------------------------------------------------------------

function costLines(facts: RunFacts): string[] {
  const { cost } = facts;
  const agents = Object.entries(cost.agentUsd).map(([agent, value]) => `${agent} ${money(value)} (${plural(cost.agentCalls[agent] ?? 0, 'call')})`);
  return [
    `Cost: ${money(cost.totalUsd)} in all: Tirion ${money(cost.tirionUsd)} for ${plural(cost.writerRuns, 'Writer run')} (its own reported cost); Omega agents: ${agents.length === 0 ? 'no model calls' : agents.join(', ')}.`,
    `Tirion's own savings: ${cost.savingsUsd === undefined ? 'not reported' : money(cost.savingsUsd)}.`,
  ];
}

function timeLine(facts: RunFacts): string {
  const gapFrom = facts.longestGapFrom === undefined || facts.longestGapMs < 60_000 ? '' : ` (from ${time(facts.longestGapFrom)})`;
  const down = facts.downMs >= 60_000 ? `; down ${durationText(facts.downMs)} between a stop and the pick-up` : '';
  return `Ran ${durationText(facts.ranMs)} unattended; active ${durationText(facts.activeMs)}; longest quiet gap ${durationText(facts.longestGapMs)}${gapFrom}${down}. Taken from the log's own timestamps.`;
}

function footerLines(facts: RunFacts): string[] {
  return [...section(facts, ['cost'], () => costLines(facts)), ...section(facts, [], () => [timeLine(facts)]), NEXT_RUN].map((line) => `- ${line}`);
}

function intro(text: string | undefined): string[] {
  return text === undefined || text.trim() === '' ? [] : [text.trim(), ''];
}

/** `A run on o/cron and o/actual · Sat 19 Dec 2026, 07:03–13:05 IST · night.log · graveyard-shift abc1234`. */
function whereLine(facts: RunFacts): string {
  const repos = facts.repos.map(repoName);
  const commit = facts.crewCommit === undefined ? '' : ` \u00b7 graveyard-shift ${facts.crewCommit}`;
  return `${runTitle(facts)} on ${listText(repos) || 'no repo'} \u00b7 ${spanText(new Date(facts.startedAt), new Date(facts.endedAt), facts.zone)} \u00b7 [night.log](night.log)${commit}`;
}

/** The full morning report. */
export function renderReport(facts: RunFacts, words: ReporterWords = factsOnlyWords(facts)): string {
  const suggestions = words.suggestions ?? safeSuggestions(facts);
  const lines = [
    `# Morning report: ${facts.run}`,
    '',
    `> ${words.headline}`,
    '',
    ...section(facts, ['files', 'hours', 'restarts'], () => summaryLines(facts)).map((line) => `- ${line}`),
    '',
    ...section(facts, [], () => [whereLine(facts)]),
    '',
    `_${PLANTED_BUGS}_`,
    '',
    '## \u26a0\ufe0f What went wrong',
    '',
    ...section(facts, ['problems'], () => wentWrongLines(facts, words)),
    '',
    '## \u2705 What was done',
    '',
    ...section(facts, ['files'], () => doneLines(facts)),
    '',
    `## \ud83d\udd50 The ${facts.runWord}, hour by hour`,
    '',
    ...section(facts, ['hours'], () => hourLines(facts)),
    '',
    '## \ud83e\uddea The test-strength map',
    '',
    ...section(facts, ['survey'], () => surveyLines(facts)),
    '',
    '## \ud83d\ude4b Needs you',
    '',
    ...section(facts, ['files'], () => needsYouLines(facts)),
    '',
    '## \ud83d\udca1 Suggestions',
    '',
    ...(suggestions.length === 0 ? [`None this ${facts.runWord}.`] : suggestions.map((item) => `- ${item}`)),
    ...(words.signoff === undefined ? [] : ['', `_${words.signoff}_`]),
    '',
    '## \ud83d\udcb8 Cost and time',
    '',
    ...footerLines(facts),
    '',
  ];
  return lines.join('\n');
}

/** The Discord message (also saved as morning-report-short.md): the headline, the summary, the pull requests. */
export function renderDiscord(facts: RunFacts, words: ReporterWords = factsOnlyWords(facts)): string {
  const lines: string[] = [...section(facts, [], () => [`**Morning report ${facts.run}** \u00b7 ${spanText(new Date(facts.startedAt), new Date(facts.endedAt), facts.zone)}`]), words.headline];
  lines.push(...section(facts, ['files', 'hours', 'restarts'], () => summaryLines(facts)).map((line) => `\u2022 ${line}`));
  lines.push(
    ...section(facts, [], () => {
      const [first] = facts.problems;
      return first === undefined ? [] : [`\u26a0\ufe0f ${plural(facts.problems.length, 'thing')} went wrong; first: ${capital(first.text)} (${first.outcome})`];
    }),
  );
  lines.push(
    ...section(facts, [], () => {
      const found: string[] = [];
      for (const file of facts.files.filter((item) => item.prNumber !== undefined)) {
        const gate = file.gate === undefined ? 'gate not read' : `gate ${file.gate.state} at ${sha(file.gate.sha)}`;
        found.push(`\u2705 #${String(file.prNumber)} ${file.file}: ${gate} ${file.prUrl ?? ''}`.trim());
      }
      for (const file of facts.files) {
        const open = openWaiting(file).length;
        if (open > 0) found.push(`\ud83d\ude4b ${file.file}: waiting for you: approve ${plural(open, 'planted bug')} (npm run approve)`);
      }
      return found;
    }),
  );
  if (lines.length > DISCORD_MAX_LINES) {
    const kept = lines.slice(0, DISCORD_MAX_LINES - 1);
    kept.push(`\u2026 and ${plural(lines.length - kept.length, 'more line')} in morning-report.md`);
    return kept.join('\n');
  }
  return lines.join('\n');
}

/** The same things as the report's "Needs you", or that they could not be worked out. */
function voiceNeeds(facts: RunFacts): string {
  const unknown = 'What needs you could not be worked out: the written report says why.';
  if (facts.unknown?.files !== undefined) return unknown;
  try {
    const prs = reviewable(facts).length;
    const mutants = facts.files.reduce((sum, file) => sum + openWaiting(file).length, 0);
    const others = toLookAt(facts).length;
    const needs: string[] = [];
    if (prs > 0) needs.push(`${plural(prs, 'pull request')} to review`);
    if (mutants > 0) needs.push(`${plural(mutants, 'planted bug')} to decide on`);
    if (others > 0) needs.push(`${plural(others, 'file')} to look at`);
    return needs.length === 0 ? 'Nothing needs you.' : `Needs you: ${listText(needs)}.`;
  } catch {
    return unknown;
  }
}

/** The voice note's script: the headline and "Needs you", short enough for about 30 seconds. */
export function voiceScript(facts: RunFacts, words: ReporterWords = factsOnlyWords(facts)): string {
  const tail = voiceNeeds(facts);
  const spoken = `${words.headline.replaceAll(/[`*_]/g, '')} ${tail}`.split(/\s+/);
  return spoken.length <= VOICE_MAX_WORDS ? spoken.join(' ') : `${spoken.slice(0, VOICE_MAX_WORDS).join(' ')}\u2026`;
}
