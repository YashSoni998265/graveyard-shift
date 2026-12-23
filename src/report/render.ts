// The full morning report (runs/<run>/morning-report.md), from one set of facts (docs/morning-report.md): the short
// version on top, the same lines Discord, the email and the voice note say (src/report/short.ts), then a line and
// "🔎 The details", each part in its own fold: what went wrong file by file, each pull request (its proof, its newest
// reading, its issues, its commits), the night hour by hour, the test-strength map, the planted bugs waiting for a
// person, suggestions, and cost and time. Every number comes from the facts; the Reporter agent's words
// (src/roles/reporter.ts), when they pass the number check, replace only the plain facts-only sentences.
import { durationText, durationUpText } from '../workflow/clock.ts';
import { type CauseFact, FACT_PART_WORDS, FOUND_LATER, type FactPart, type FileFact, type MutantNote, type Problem, type RestartFact, type RunFacts, checksText, fileCause, issuesText, stillOpenPr, whyOf } from './facts.ts';
import { CONFIRMED_AFTER_MERGE, type ReporterWords, type ShortReport, capital, checkedSuggestions, costWords, factsOnlyWords, listText, markdownTop, money, plural, safeSuggestions, shortRepo, shortReport, spanOf, time } from './short.ts';
import { dateIn, spanText } from './when.ts';

export {
  COMIC_PANELS,
  type ComicPanels,
  type ReporterWords,
  VOICE_MAX_WORDS,
  VOICE_OPENING,
  type VoiceLine,
  type VoiceTopic,
  comicTitle,
  factsOnlyComic,
  factsOnlyWords,
  renderDiscord,
  suggestionsOf,
  voiceLines,
  voiceScript,
  withoutAsides,
} from './short.ts';

/** "Planted bugs", explained once in plain words. */
export const PLANTED_BUGS = 'Planted bugs are small deliberate bugs Stryker plants in a copy of the code, to see whether the tests notice.';
/** Nothing schedules runs: a person starts each one (docs/design.md, "Commands"). */
export const NEXT_RUN = 'Next run: none is scheduled; it starts when a person runs `npm run shift`.';
/** Raw messages shown for one finding, and how much of each; night.log has the rest. */
const MAX_RAW_PER_PROBLEM = 1;
const MAX_RAW_CHARS = 240;
/** Longest piece of code quoted outside the details. */
const MAX_CODE_CHARS = 60;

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

/** One fold of the details: its summary, then its lines. */
function fold(summary: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : [`<details><summary>${summary}</summary>`, '', ...lines, '', '</details>', ''];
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

// ---- what went wrong -----------------------------------------------------------------------------------------------

/** One sentence: what happened, what it cost, whether it is fixed; its time in the run's own zone. */
export function problemLine(problem: Problem, zone: string): string {
  return `- **${spanOf(problem.first, problem.last, zone)}** ${capital(problem.text)}; it cost ${problem.cost}; ${problem.outcome}.`;
}

/** One cause in one sentence: what happened (and when, for a drop or a restart), what it cost, what happens next. */
export function causeLine(cause: CauseFact, zone: string): string {
  const when = cause.timed ? `**${spanOf(cause.first, cause.last, zone)}** ` : '';
  return `- ${when}${capital(cause.text)}. Cost: ${cause.cost}; ${cause.outcome}.`;
}

/** The lines of one cause, file by file, each with its first raw message. */
function causeDetail(facts: RunFacts, cause: CauseFact): string[] {
  const own = facts.problems.filter((problem) => !problem.routine && problem.cause === cause.kind);
  const lines = own.flatMap((problem) => {
    const raw = problem.details.slice(0, MAX_RAW_PER_PROBLEM).map((line) => `    - ${escapeRaw(clip(line, MAX_RAW_CHARS))}`);
    const more = problem.details.length - raw.length;
    const rest = more > 0 ? [`    - \u2026 and ${String(more)} more like it in [night.log](night.log)`] : [];
    const each = (problem.lines ?? []).map((line) => `    - ${escapeRaw(line)}`);
    const when = problem.when ?? spanOf(problem.first, problem.last, facts.timeZone);
    return [`  - ${escapeRaw(`${when} ${capital(problem.text)}; ${problem.outcome}`)}.`, ...each, ...raw, ...rest];
  });
  return [`- **${escapeRaw(capital(cause.text))}**`, ...lines];
}

function intro(text: string | undefined): string[] {
  return text === undefined || text.trim() === '' ? [] : [text.trim(), ''];
}

/** Every cause, the costliest first, then file by file, then the crew's routine: one fold, nothing cut. */
function wentWrongLines(facts: RunFacts, words: ReporterWords): string[] {
  const routine = facts.routine.length === 0 ? [`Nothing to count this ${facts.runWord}.`] : facts.routine.map((entry) => `- ${capital(entry.text)}.`);
  const causes = facts.causes.length === 0 ? ['Nothing went wrong that the records show.'] : facts.causes.map((cause) => causeLine(cause, facts.timeZone));
  const byFile = facts.causes.flatMap((cause) => causeDetail(facts, cause));
  return [
    `> ${words.headline}`,
    '',
    ...intro(words.wentWrong),
    ...causes,
    ...(byFile.length === 0 ? [] : ['', '**File by file**', '', ...byFile]),
    '',
    '**\ud83d\udd01 Working as designed**',
    '',
    ...routine,
  ];
}

// ---- each pull request ---------------------------------------------------------------------------------------------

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

/** The newest reading in one line: the CI checks and SonarQube's gate apart, the open issues, who read it and when. */
function readingText(file: FileFact, zone: string): string {
  const gate = file.gate;
  if (gate === undefined) return 'Newest reading: none (the gate was never read)';
  const links = [file.sonarUrl === undefined ? '' : `[SonarQube](${file.sonarUrl})`, file.prUrl === undefined ? '' : `[checks](${file.prUrl}/checks)`].filter((link) => link !== '');
  const who = `${gate.by === 'watch' ? 'watch mode' : 'the Gatekeeper'} at ${time(gate.at, zone)}`;
  let checks = 'still running';
  if (gate.checks === 'passed') checks = 'passed';
  else if (gate.checks === 'failed') checks = escapeRaw(checksText(gate.failedChecks));
  else if (gate.checks === 'unknown') checks = 'not recorded';
  const sonar = gate.gate === 'OK' ? 'Passed' : gate.gate === 'ERROR' ? 'Failed' : `not read (${gate.gate})`;
  const ready = file.ready ? '; ready to merge' : '';
  return `Newest reading (${who}, at \`${sha(gate.sha)}\`): CI checks ${gate.checks === 'failed' ? `failed: ${checks}` : checks}; SonarQube quality gate: ${sonar}; ${plural(gate.issues, 'open issue')}${ready}${links.length === 0 ? '' : ` (${links.join(', ')})`}`;
}

function decisionText(note: MutantNote, zone: string): string {
  const decision = note.decision;
  if (decision === undefined) return '';
  if (decision.status === 'approved') {
    const when = decision.decidedAt === undefined ? '' : `, ${dateIn(new Date(decision.decidedAt), zone)} ${time(decision.decidedAt, zone)}`;
    return `approved by a person (${decision.reviewer ?? 'unnamed'}${when}): \u201c${decision.reason ?? 'no reason given'}\u201d`;
  }
  return decision.status === 'pending' ? 'still waits in the inbox' : `${decision.status} in the inbox`;
}

function proverText(note: MutantNote): string {
  return note.proverWhy === undefined ? (note.noReason ?? 'the Prover agent gave no reason') : `the Prover: ${note.proverWhy}`;
}

function mutantLine(note: MutantNote, zone: string): string {
  const decided = decisionText(note, zone);
  return `- \`${note.description}\` \u2014 ${escapeRaw(proverText(note))}${decided === '' ? '' : ` \u2014 ${escapeRaw(decided)}`}`;
}

/** The reason the mutants share, when they all share one: said once instead of once per mutant. */
function sharedReason(notes: readonly MutantNote[], zone: string): { prover: string; decided: string } | undefined {
  const [first] = notes;
  if (first === undefined) return undefined;
  const prover = proverText(first);
  const decided = decisionText(first, zone);
  return notes.every((note) => proverText(note) === prover && decisionText(note, zone) === decided) ? { prover, decided } : undefined;
}

function approvedLines(file: FileFact, zone: string): string[] {
  if (file.approved.length === 0) return [];
  const shared = sharedReason(file.approved, zone);
  const head = `${plural(file.approved.length, 'planted bug')} the tests cannot reach count as caught, because a person approved ${file.approved.length === 1 ? 'it' : 'them'}`;
  const why = shared === undefined ? ': the reasons are in the details below.' : `: ${shared.decided === '' ? 'no decision recorded' : shared.decided}. ${capital(shared.prover)}`;
  return [`  - ${head}${why}`];
}

/** Its mark: ✅ ready to merge, ⚠️ needs a look, ⏳ not finished, ❔ never read. */
function readyMark(file: FileFact): string {
  const after = file.afterMerge;
  if (after?.state === 'CLOSED') return '\u2716\ufe0f';
  if (after?.state === 'MERGED') {
    if (after.stillOpen > 0) return '\u26a0\ufe0f';
    return after.waiting > 0 ? '\u23f3' : '\u2705';
  }
  if (file.gate === undefined) return '\u2754';
  if (file.ready) return '\u2705';
  return fileCause(file) === undefined ? '\u23f3' : '\u26a0\ufe0f';
}

/** What a pull request that is not ready says beside its mark. */
function notReadyWords(file: FileFact): string {
  if (file.ready || (file.afterMerge !== undefined && file.afterMerge.state !== 'OPEN')) return '';
  const cause = fileCause(file);
  if (file.gate === undefined) return '; never read';
  if (cause === 'new_issues') return `; SonarQube found ${plural(file.gate.issues, 'new issue')} in the fix (Needs you)`;
  if (cause === 'check_failed') return `; a CI check failed (Needs you)`;
  if (cause === 'gate_failed') return '; its quality gate failed (Needs you)';
  return '; its checks had not finished';
}

/** The rules the ready pull requests fix, over all of them: `“Name” ×7, “Other” ×2`. */
function allRules(files: readonly FileFact[]): string {
  const counts = new Map<string, number>();
  for (const file of files) for (const rule of file.rules) counts.set(rule.name, (counts.get(rule.name) ?? 0) + rule.count);
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => `\u201c${name}\u201d \u00d7${String(count)}`)
    .join(', ');
}

/**
 * What a pull request did: before it is merged it is a fix for its issues; after the night, SonarQube's word on them
 * (confirmed.json): fixed, still open on main, or waiting for SonarQube's next analysis of main.
 */
function prWords(file: FileFact, issues: number): string {
  const after = file.afterMerge;
  if (after?.state === 'CLOSED') return `closed without merging; it was a fix for ${plural(issues, 'issue')}`;
  if (after?.state !== 'MERGED') return `a fix for ${plural(issues, 'issue')}`;
  // Only what is so: no "0 issues fixed" (Run 3's hono #10 fixed none, and its issue is still open on main).
  if (after.fixed === 0 && after.waiting === 0 && after.stillOpen > 0) return `merged; ${after.stillOpen === 1 ? 'its issue is' : `its ${String(after.stillOpen)} issues are`} still open on main`;
  const parts = after.fixed === 0 ? [] : [`${plural(after.fixed, 'issue')} fixed, ${CONFIRMED_AFTER_MERGE}`];
  if (after.stillOpen > 0) parts.push(`${String(after.stillOpen)} still open on main`);
  if (after.waiting > 0) parts.push(`${String(after.waiting)} waiting for SonarQube's next analysis of main`);
  if ((after.fixedElsewhere ?? 0) > 0) parts.push(`${String(after.fixedElsewhere ?? 0)} fixed by another pull request`);
  return parts.length === 0 ? 'merged' : `merged; ${parts.join(', ')}`;
}

/** One line per pull request, then its proof, its newest reading, its rules, its issues and its commits. */
function pullRequestLines(facts: RunFacts): string[] {
  const prs = facts.files.filter((file) => file.prNumber !== undefined);
  if (prs.length === 0) return [`No pull requests this ${facts.runWord}.`];
  const lines: string[] = [];
  const proof: string[] = [];
  const repoCount = new Set(prs.map((file) => file.repo)).size;
  for (const file of prs) {
    const issues = Math.max(file.issueKeys.length - file.notFixed, 0);
    const approved = file.approved.length === 0 ? '' : `; ${plural(file.approved.length, 'planted bug')} approved by a person`;
    lines.push(`- ${readyMark(file)} ${prRef(file)} \`${file.file}\`${repoCount > 1 ? ` (${shortRepo(file.repo)})` : ''}: ${prWords(file, issues)}${notReadyWords(file)}${approved}.`);
    const rules = rulesText(file);
    const shared = sharedReason(file.approved, facts.timeZone) !== undefined;
    const commits = file.commits.map((commit) => `${commit.task === 'A' ? 'tests' : 'fix'} \`${sha(commit.sha)}\``);
    const issueLines = file.issues.map((issue) => `  - ${issue.answer === undefined ? '' : `${issue.said ?? issue.answer}, `}line ${issue.line === undefined ? '?' : String(issue.line)}: ${escapeRaw(issue.message)}`);
    const open = file.gate === undefined || file.gate.issueList.length === 0 ? [] : [`  - Open now: ${escapeRaw(issuesText(file.gate.issueList))}.`];
    proof.push(
      `- **#${String(file.prNumber)}** \`${file.file}\`${rules === '' ? '' : `: ${rules}`}`,
      `  - Proof: ${proofText(file) || 'no planted bugs recorded'}.`,
      `  - ${readingText(file, facts.timeZone)}.`,
      ...open,
      ...approvedLines(file, facts.timeZone).map((line) => `  ${line}`),
      ...file.approved.map((note) => `    ${shared ? `- \`${note.description}\`` : mutantLine(note, facts.timeZone)}`),
      ...issueLines,
      ...(commits.length === 0 ? [] : [`  - Commits: ${commits.join(', ')}.`]),
    );
  }
  const fixedRules = allRules(prs.filter((file) => file.ready && fileCause(file) === undefined));
  const rules = fixedRules === '' ? [] : ['', `The rules the issues of the pull requests that are ready to merge come from: ${fixedRules}.`];
  return [...lines, ...rules, '', ...proof];
}

// ---- the run hour by hour ------------------------------------------------------------------------------------------

function agentCell(hour: RunFacts['hours'][number]): string {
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
    `${idle === 0 ? 'Every hour had work in it' : `Nothing ran in ${plural(idle, 'hour')}`}; Tirion, SonarQube and the Omega agents all worked in ${String(facts.hoursAllWorked)} of ${plural(facts.hours.length, 'hour')}.`,
    '',
    ...rows,
    '',
    "From events.jsonl: issues read are SonarQube issue searches (by the Scout, by Tirion and with each gate read), rules read are Tirion's show_rule calls, and the Reporter's own call counts in the hour it answered.",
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
    `${plural(survey.filesMeasured, 'file')} measured so far: the tests caught ${String(survey.caught)} of ${String(survey.mutants)} planted bugs ` +
      `(${survey.score === null ? 'no score' : `${String(survey.score)}%`}); ${String(survey.notSurveyed)} ranked files wait. The map: [survey.md](survey.md).`,
  ];
  const bug = survey.bugOfTheNight;
  const plain = bug === undefined ? undefined : plainMutant(bug.example);
  if (bug !== undefined) {
    const what = plain ?? `\`${clip(bug.example)}\``;
    lines.push('', `**Bug of the ${facts.runWord}:** ${what} went unnoticed, in the best-tested file of the map (${String(bug.fileScore)}%).`);
  }
  if (survey.weakest.length === 0) return lines;
  const rows = ['| # | Function | File | Not caught | Its score | File score |', '| --- | --- | --- | --- | --- | --- |'];
  survey.weakest.forEach((spot, index) => {
    const own = spot.score === undefined ? 'not kept' : `${String(spot.score)}%`;
    rows.push(`| ${String(index + 1)} | \`${spot.functionName}\` | ${repoName(spot.repo)}: ${spot.file} | ${String(spot.notCaught)} | ${own} | ${String(spot.fileScore)}% |`);
  });
  const raw = bug === undefined ? [] : ['', `The bug of the ${facts.runWord}, as Stryker wrote it: \`${bug.example}\``];
  return [...lines, '', `**The ${plural(survey.weakest.length, 'weakest spot')}**`, '', ...rows, ...raw];
}

// ---- needs you, in full --------------------------------------------------------------------------------------------

/** What the crew does next run with the files it did not finish, by cause: none of them is a to-do for a person. */
const NEXT_RUN_GROUPS: readonly { readonly causes: readonly string[]; readonly words: (count: number) => string }[] = [
  { causes: ['clock'], words: (count) => `the ${String(count)} the clock stopped` },
  { causes: ['network'], words: (count) => `the ${String(count)} lost to the network` },
  { causes: ['stryker_failed', 'not_proven', 'gave_up', 'found_later'], words: (count) => `the ${String(count)} it gave up on` },
  { causes: ['stopped', 'unfinished', 'refused'], words: (count) => `the ${String(count)} ${count === 1 ? 'other' : 'others'}` },
];

/** One short line on what happens next run, without a person, to the files the crew did not finish. */
function nextRunLine(facts: RunFacts): string[] {
  // Each cause found after the night is one kind of giving up.
  const causeOf = (file: FileFact): string => {
    const cause = fileCause(file) ?? '';
    return cause.startsWith(FOUND_LATER) ? 'found_later' : cause;
  };
  const count = (causes: readonly string[]): number => facts.files.filter((file) => causes.includes(causeOf(file))).length;
  const again = NEXT_RUN_GROUPS.map((group) => ({ group, count: count(group.causes) }))
    .filter((entry) => entry.count > 0)
    .map((entry) => entry.group.words(entry.count));
  const refused = count(['nothing_to_prove']);
  const parts = [
    ...(again.length === 0 ? [] : [`the Scout can retry ${listText(again)}`]),
    ...(refused === 0 ? [] : [`the ${String(refused)} with nothing to prove ${refused === 1 ? 'stays refused unless its' : 'stay refused unless their'} code changes`]),
  ];
  const files = facts.files.filter((file) => [...NEXT_RUN_GROUPS.flatMap((group) => group.causes), 'nothing_to_prove'].includes(causeOf(file))).length;
  return parts.length === 0 ? [] : ['', `Not for you: of the ${plural(files, 'file')} left unfinished, ${parts.join('; ')}.`];
}

/** Each file's planted bugs that wait for a person, each with the Prover's reason (said once when they share it). */
function waitingDetails(facts: RunFacts): string[] {
  return facts.files.flatMap((file) => {
    const open = openWaiting(file);
    if (open.length === 0) return [];
    const shared = sharedReason(open, facts.timeZone);
    const head = `- **\`${file.file}\`**${inRepo(file.repo)}: ${plural(open.length, 'planted bug')}${shared === undefined ? '' : `; ${escapeRaw(shared.prover)}`}`;
    return [head, ...open.map((note) => `  ${shared === undefined ? mutantLine(note, facts.timeZone) : `- \`${note.description}\``}`)];
  });
}

/** Every action with its links: each pull request to merge, each one to look at and why, the planted bugs to decide on. */
function needsYouLines(facts: RunFacts): string[] {
  const lines: string[] = [];
  const review = facts.files.filter((file) => file.prNumber !== undefined && file.ready && fileCause(file) === undefined);
  const pending = facts.files.filter((file) => stillOpenPr(file) && !file.ready && fileCause(file) === undefined && ['pr_ready', 'gate_pending', 'fixed'].includes(file.status));
  if (review.length > 0) lines.push(`- Review and merge ${listText(review.map(prRef))}; the crew never merges.`);
  if (pending.length > 0) lines.push(`- Review ${listText(pending.map(prRef))} once ${pending.length === 1 ? 'its checks finish' : 'their checks finish'}.`);
  for (const file of facts.files) {
    const cause = fileCause(file);
    if (cause === 'new_issues') lines.push(`- Fix or close ${prRef(file)} (\`${file.file}\`): SonarQube found ${escapeRaw(issuesText(file.gate?.issueList ?? [])) || plural(file.gate?.issues ?? 0, 'new issue')} in the fix.`);
    if (cause === 'check_failed') lines.push(`- Re-run or close ${prRef(file)} (\`${file.file}\`): ${escapeRaw(checksText(file.gate?.failedChecks ?? []))}.`);
    if (cause === 'gate_failed') {
      const why = file.gateFinding === undefined ? 'its SonarQube gate fails' : `its SonarQube gate fails on ${file.gateFinding}`;
      lines.push(`- Close ${prRef(file)} (\`${file.file}\`), or add the test: ${why}.`);
    }
  }
  const waiting = waitingDetails(facts);
  if (facts.waitingMutants > 0) {
    lines.push(`- Decide on ${plural(facts.waitingMutants, 'planted bug')} in ${plural(facts.waitingFiles, 'file')} that the tests cannot catch (\`npm run approve\`), with the Prover's reasons below.`);
  }
  const decided = facts.files
    .filter((file) => file.waiting.length > 0 && openWaiting(file).length === 0)
    .flatMap((file) => ['', `**Decided since the ${facts.runWord}: ${plural(file.waiting.length, 'planted bug')} in ${file.file}**`, '', ...file.waiting.map((note) => mutantLine(note, facts.timeZone))]);
  const head = lines.length === 0 ? ['Nothing. Have a coffee.'] : [`${capital(plural(facts.needsYouItems, 'thing'))}, about ${facts.needsYouTime} in all:`, '', ...lines];
  return [...head, ...(waiting.length === 0 ? [] : ['', ...waiting]), ...decided, ...nextRunLine(facts)];
}

// ---- cost and time -------------------------------------------------------------------------------------------------

function costLines(facts: RunFacts): string[] {
  const { cost } = facts;
  const estimates = costWords(cost);
  const agents = Object.entries(cost.agentUsd).map(([agent, value]) => `the ${capital(agent)} agent ${money(value)} (${plural(cost.agentCalls[agent] ?? 0, 'call')})`);
  return [
    `Cost: ${money(cost.totalUsd)} in all: Tirion ${money(cost.tirionUsd)} (${plural(cost.writerRuns, 'Writer run')}), ${agents.length === 0 ? 'no agent calls' : agents.join(', ')}. ` +
      `Tirion's own savings: ${cost.savingsUsd === undefined ? 'not reported' : money(cost.savingsUsd)}.` +
      (estimates === undefined ? '' : ` ${estimates.sentence}`),
  ];
}

function restartText(restart: RestartFact, zone: string): string {
  if (restart.stoppedAt === undefined) return `${time(restart.pickedUpAt, zone)} started over (an earlier start had left nothing to pick up)`;
  const from = restart.step === undefined ? 'from the beginning' : `from step ${String(restart.step)} of ${String(restart.steps)}`;
  return `${time(restart.stoppedAt, zone)} stopped, ${time(restart.pickedUpAt, zone)} picked up again ${from}`;
}

function timeLine(facts: RunFacts): string {
  const gapFrom = facts.longestGapFrom === undefined || facts.longestGapMs < 60_000 ? '' : ` (from ${time(facts.longestGapFrom, facts.timeZone)})`;
  const down = facts.downMs >= 60_000 ? `; down ${durationText(facts.downMs)} between a stop and the pick-up` : '';
  return `Active ${durationText(facts.activeMs)} of the ${durationText(facts.ranMs)} it ran unattended; longest quiet gap ${durationUpText(facts.longestGapMs)}${gapFrom}${down}.`;
}

/** `A night on cron and actual · Sat 19 Dec 2026, 07:03–13:05 IST · night.log · graveyard-shift abc1234`. */
function whereLine(facts: RunFacts): string {
  const repos = facts.repos.map(shortRepo);
  const commit = facts.crewCommit === undefined ? '' : ` \u00b7 graveyard-shift ${facts.crewCommit}`;
  return `${runTitle(facts)} on ${listText(repos) || 'no repo'} \u00b7 ${spanText(new Date(facts.startedAt), new Date(facts.endedAt), facts.timeZone, facts.zone)} \u00b7 [night.log](night.log)${commit}`;
}

function costTimeLines(facts: RunFacts): string[] {
  const restarts = facts.restarts.length === 0 ? 'No restarts.' : `Restarts: ${facts.restarts.map((restart) => restartText(restart, facts.timeZone)).join('; ')}.`;
  return [
    ...section(facts, ['cost'], () => costLines(facts)),
    ...section(facts, [], () => [timeLine(facts)]),
    ...section(facts, ['restarts'], () => [restarts]),
    NEXT_RUN,
    ...section(facts, [], () => [whereLine(facts)]),
  ].map((line) => `- ${line}`);
}

// ---- the whole report ----------------------------------------------------------------------------------------------

/** `Morning report · Tue 22 Dec 2026`. */
function reportTitle(facts: RunFacts): string {
  const day = spanText(new Date(facts.startedAt), new Date(facts.endedAt), facts.timeZone, facts.zone).split(', ')[0] ?? facts.run;
  return `Morning report \u00b7 ${day}`;
}

/** The full morning report: the short version on top, then every detail, each part in its own fold. */
export function renderReport(facts: RunFacts, words: ReporterWords = factsOnlyWords(facts), short: ShortReport = shortReport(facts, words)): string {
  const suggestions = words.suggestions === undefined ? safeSuggestions(facts) : checkedSuggestions(facts, words.suggestions);
  const waitingTitle =
    facts.waitingMutants > 0
      ? `\ud83d\ude4b Needs you, in full: the ${plural(facts.waitingMutants, 'planted bug')} waiting for you, with the Prover's reasons`
      : '\ud83d\ude4b Needs you, in full';
  const cost = facts.unknown?.cost === undefined ? `${money(facts.cost.totalUsd)} \u00b7 ` : '';
  const lines = [
    ...markdownTop(short, reportTitle(facts)),
    '',
    '---',
    '',
    '## \ud83d\udd0e The details',
    '',
    `_${PLANTED_BUGS}_`,
    '',
    ...fold('\u26a0\ufe0f What went wrong, file by file', section(facts, ['problems'], () => wentWrongLines(facts, words))),
    ...fold('\u2705 Each pull request: its proof, its newest reading, its issues and its commits', section(facts, ['files'], () => pullRequestLines(facts))),
    ...fold(`\ud83d\udd50 The ${facts.runWord} hour by hour: Tirion, SonarQube and the Omega agents`, section(facts, ['hours'], () => hourLines(facts))),
    ...fold('\ud83e\uddea The test-strength map', section(facts, ['survey'], () => surveyLines(facts))),
    ...fold(waitingTitle, section(facts, ['files'], () => needsYouLines(facts))),
    ...fold('\ud83d\udca1 Suggestions', [...(suggestions.length === 0 ? [`None this ${facts.runWord}.`] : suggestions.map((entry) => `- ${entry}`)), ...(words.signoff === undefined ? [] : ['', `_${words.signoff}_`])]),
    ...fold(`\ud83d\udcb8 Cost and time: ${cost}${facts.restarts.length === 0 ? 'no restarts' : plural(facts.restarts.length, 'restart')}`, costTimeLines(facts)),
  ];
  return `${lines.join('\n').trimEnd()}\n`;
}
