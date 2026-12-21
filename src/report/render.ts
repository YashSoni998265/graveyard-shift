// The morning report in its three formats, all from one set of facts (docs/morning-report.md): the full markdown
// report (runs/<run>/morning-report.md), the short Discord message (the comic strip under the headline, at most 20
// lines, also saved as morning-report-short.md and sent as the email digest) and the voice note's script, which the
// Reporter reads in one voice (at most 45 seconds). Every number comes from the facts;
// the Reporter agent's words (src/roles/reporter.ts), when they pass the number check, replace only the plain
// facts-only sentences. The page is for a busy person: the headline and a summary of at most 6 lines come first, plain
// words throughout, and the long lists (each planted bug, each raw message, each issue) wait inside <details> blocks.
import { durationText, hhmm } from '../workflow/clock.ts';
import {
  type CauseFact,
  FACT_PART_WORDS,
  type FactPart,
  type FileFact,
  type HourFact,
  MAX_CAUSES,
  type MutantNote,
  type Problem,
  type RestartFact,
  type RunFacts,
  fileCause,
  whyOf,
} from './facts.ts';
import { spanText } from './when.ts';

/** The comic-strip recap, "The night in 4 panels": one line each, from the facts. */
export interface ComicPanels {
  readonly start: string;
  readonly hardest: string;
  readonly bestFix: string;
  readonly handover: string;
}

/** The panels in order, each with its emoji and its name. */
export const COMIC_PANELS: readonly { readonly key: keyof ComicPanels; readonly emoji: string; readonly label: string }[] = [
  { key: 'start', emoji: '\ud83c\udf19', label: 'The start' },
  { key: 'hardest', emoji: '\u26c8\ufe0f', label: 'The hardest moment' },
  { key: 'bestFix', emoji: '\ud83d\udee0\ufe0f', label: 'The best fix' },
  { key: 'handover', emoji: '\u2615', label: 'The handover' },
];

/** The words the Reporter writes around the facts. Every number in them must be one of the facts. */
export interface ReporterWords {
  /** One sentence in the crew's voice: what was fixed and what needs a person. */
  readonly headline: string;
  /** The comic strip; the facts-only panels when the Reporter gave none. */
  readonly comic?: ComicPanels;
  /** One sentence before the list of what went wrong. */
  readonly wentWrong?: string;
  readonly suggestions?: readonly string[];
  /** One closing line. */
  readonly signoff?: string;
}

/** 15 lines for a phone screen, and the comic strip's title and 4 panels. */
export const DISCORD_MAX_LINES = 20;
/** The causes of what went wrong the Discord message names, the costliest first. */
const DISCORD_CAUSES = 2;
/** About 44 seconds at 170 words a minute; the recording itself checks it runs at most 45. */
export const VOICE_MAX_WORDS = 125;
export const SUMMARY_MAX_LINES = 6;
/** "Planted bugs", explained once in plain words. */
export const PLANTED_BUGS = 'Planted bugs are small deliberate bugs Stryker plants in a copy of the code, to see whether the tests notice.';
/** Nothing schedules runs: a person starts each one (docs/design.md, "Commands"). */
export const NEXT_RUN = 'Next run: none is scheduled; it starts when a person runs `npm run shift`.';
/** Raw messages shown for one finding, and how much of each; night.log has the rest. */
const MAX_RAW_PER_PROBLEM = 1;
const MAX_RAW_CHARS = 240;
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

/** `repo` for `github.com/owner/repo`. */
function shortRepo(repo: string): string {
  return repo.split('/').at(-1) ?? repo;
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
  return { headline: `${opening}${rough}${fixed}, and ${needs}.${networkSentence(facts)}`, suggestions: safeSuggestions(facts) };
}

/** ` The network was down for 35 min and cost 5 files.`, or nothing when it never was (or only for a moment). */
function networkSentence(facts: RunFacts): string {
  const network = facts.network;
  if (network === undefined) return '';
  const span = Date.parse(network.to) - Date.parse(network.from);
  if (span < 60_000) return '';
  const lost = network.lostFiles.length === 0 ? '' : ` and cost ${plural(network.lostFiles.length, 'file')}`;
  return ` The network was down for ${durationText(span)}${lost}.`;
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
  const cause = (kind: string): CauseFact | undefined => facts.causes.find((item) => item.kind === kind);
  const cutOff = cause('prover_cut_off');
  if (cutOff !== undefined) found.push(`Give the Prover agent a larger max_tokens: its answer was cut off ${cutOff.count === 1 ? 'once' : `${String(cutOff.count)} times`}.`);
  if (cause('prover_agent') !== undefined) {
    found.push("Get the Prover agent running again: without it the hand-backs carry only the code's own check results (its error is under What went wrong).");
  }
  const stryker = cause('stryker_failed');
  if (stryker !== undefined && stryker.files.length > 0 && stryker.unreached === stryker.files.length) {
    const one = stryker.files.length === 1;
    found.push(`Write a first test for ${one ? 'the file' : `the ${String(stryker.files.length)} files`} Stryker failed on: no test reaches ${one ? 'it' : 'them'} yet, so nothing there can be proven.`);
  } else if (stryker !== undefined) {
    found.push(`Look at why Stryker failed on ${plural(stryker.files.length, 'file')}: each error is in the details under What went wrong.`);
  }
  const spot = facts.survey?.weakest[0];
  if (spot !== undefined) found.push(`Write tests for ${spot.functionName} in ${spot.file}: ${plural(spot.notCaught, 'planted bug')} there went unnoticed.`);
  if ((facts.survey?.failed ?? 0) > 0) found.push('Look at why Stryker failed on some survey files: survey.md keeps the last lines of each failure.');
  return found;
}

// ---- the comic strip -----------------------------------------------------------------------------------------------

/** The cause the hardest moment is about: the first one with a time (a network drop, a restart), else the costliest. */
function hardestCause(facts: RunFacts): CauseFact | undefined {
  return facts.causes.find((cause) => cause.timed) ?? facts.causes.find((cause) => cause.kind !== 'waiting') ?? facts.causes[0];
}

/** `05:31–06:06` for a cause with a time span, `05:31` for a moment. */
function spanOf(from: string, to: string): string {
  return time(from) === time(to) ? time(from) : `${time(from)}\u2013${time(to)}`;
}

function hardestPanel(facts: RunFacts): string {
  const cause = hardestCause(facts);
  if (cause === undefined) return 'Nothing went wrong that the records show.';
  const network = facts.network;
  if (cause.kind === 'network' && network !== undefined) {
    const span = Date.parse(network.to) - Date.parse(network.from);
    const lost = network.lostFiles.length === 0 ? '' : ` and took ${plural(network.lostFiles.length, 'file')} with it`;
    const what = span < 60_000 ? 'the network dropped for a moment' : `the network went dark for ${durationText(span)}${lost}`;
    return `${spanOf(network.from, network.to)}: ${what}${network.cameBack ? '; it came back' : ', and it was still down at the end'}.`;
  }
  const when = cause.timed ? `${spanOf(cause.first, cause.last)}: ` : '';
  return `${when}${capital(withoutAsides(cause.text))}.`;
}

/** The text without its ` (…)` asides, as the comic strip and the voice say it. Read in one pass, no regex. */
export function withoutAsides(text: string): string {
  let kept = '';
  let at = 0;
  for (;;) {
    const open = text.indexOf(' (', at);
    const close = open < 0 ? -1 : text.indexOf(')', open);
    const nested = close < 0 ? -1 : text.indexOf('(', open + 2);
    if (open < 0 || close < 0) return kept + text.slice(at);
    // An aside holding another `(` is kept whole: only the plain ones go.
    if (nested >= 0 && nested < close) {
      kept += text.slice(at, open + 2);
      at = open + 2;
      continue;
    }
    kept += text.slice(at, open);
    at = close + 1;
  }
}

/** The green pull request whose tests gained the most, then the one that fixed the most issues. */
function bestFixOf(facts: RunFacts): FileFact | undefined {
  const green = facts.files.filter((file) => file.prNumber !== undefined && file.gate?.state === 'passed' && fileCause(file) === undefined);
  const gain = (file: FileFact): number => (file.afterTests?.caught ?? file.before?.caught ?? 0) - (file.before?.caught ?? 0);
  const issues = (file: FileFact): number => Math.max(file.issueKeys.length - file.notFixed, 0);
  return [...green].sort((a, b) => gain(b) - gain(a) || issues(b) - issues(a) || (a.prNumber ?? 0) - (b.prNumber ?? 0))[0];
}

function bestFixPanel(facts: RunFacts): string {
  if (facts.unknown?.files !== undefined) return 'Could not work out the best fix: the report says why below.';
  const file = bestFixOf(facts);
  if (file === undefined) return `No fix made it through the gate this ${facts.runWord}.`;
  const issues = Math.max(file.issueKeys.length - file.notFixed, 0);
  const where = facts.repos.length > 1 && file.repo !== '' ? ` in ${shortRepo(file.repo)}` : '';
  const name = file.file.split('/').at(-1) ?? file.file;
  const { before, afterTests } = file;
  let tests = '';
  if (before !== undefined && afterTests !== undefined && afterTests.caught > before.caught) {
    tests = `; the tests went from catching ${String(before.caught)} of ${String(before.total)} planted bugs to ${String(afterTests.caught)}`;
  } else if (before !== undefined && before.total > 0 && before.caught === before.total) {
    tests = `; the tests already caught all ${plural(before.total, 'planted bug')}`;
  }
  return `#${String(file.prNumber)}${where}: ${plural(issues, 'SonarQube issue')} fixed in \`${name}\`${tests}, and the gate passed.`;
}

function handoverPanel(facts: RunFacts): string {
  const at = `${time(facts.endedAt)}: `;
  if (facts.unknown?.files !== undefined) return `${at}what needs you could not be worked out: the report says why below.`;
  if (facts.needsYouItems === 0) return `${at}nothing needs you. Have a coffee.`;
  const merge = reviewable(facts).length > 0 ? '; I never merge, so the pull requests wait for you' : '';
  return `${at}${plural(facts.needsYouItems, 'thing')} ${facts.needsYouItems === 1 ? 'needs' : 'need'} you, about ${String(facts.needsYouMinutes)} minutes${merge}.`;
}

/** The comic strip in plain words from the facts alone: the Reporter's own panels replace it when they pass the check. */
export function factsOnlyComic(facts: RunFacts): ComicPanels {
  const panel = (render: () => string): string => {
    try {
      return render();
    } catch (error) {
      return `Could not draw this panel: ${whyOf(error)}.`;
    }
  };
  const repos = listText(facts.repos.map(shortRepo)) || 'no repo';
  const list = facts.unknown?.files === undefined ? ` with ${plural(facts.files.length, 'file')} on the list` : '';
  return {
    start: panel(() => `${time(facts.startedAt)}: I clocked in on ${repos}${list}.`),
    hardest: panel(() => hardestPanel(facts)),
    bestFix: panel(() => bestFixPanel(facts)),
    handover: panel(() => handoverPanel(facts)),
  };
}

/** `The night in 4 panels` (or `The run in 4 panels`). */
export function comicTitle(facts: RunFacts): string {
  return `The ${facts.runWord} in ${String(COMIC_PANELS.length)} panels`;
}

/** The 4 panels, each one line: its emoji, its name and its words. */
export function comicPanels(facts: RunFacts, words: ReporterWords): string[] {
  const comic = words.comic ?? factsOnlyComic(facts);
  return COMIC_PANELS.map((panel) => `${panel.emoji} **${panel.label}:** ${comic[panel.key]}`);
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
  if (facts.pullRequests === 0 && facts.fixedIssues === 0) {
    lines.push(facts.openedPullRequests > 0 ? `Fixed: nothing this ${facts.runWord} that can be merged.` : `Fixed: nothing this ${facts.runWord}, so no pull requests.`);
  }
  else if (facts.pullRequests === 0) {
    const why = facts.kind === 'practice' ? 'practice mode opens none' : 'none was opened';
    lines.push(`Fixed ${plural(facts.fixedIssues, 'SonarQube issue')}, with no pull requests (${why}).`);
  } else {
    lines.push(`Fixed ${plural(facts.fixedIssues, 'SonarQube issue')} in ${plural(facts.pullRequests, 'pull request')}.`);
  }
  if (facts.openedPullRequests > 0) {
    const failed = facts.gatesFailed.length === 0 ? '' : `; failed on ${listText(facts.gatesFailed.map((number) => `#${String(number)}`))}`;
    lines.push(`SonarQube quality gate: Passed on ${String(facts.gatesPassed)} of ${plural(facts.openedPullRequests, 'pull request')}${failed}.`);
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
  return time(problem.first) === time(problem.last) ? time(problem.first) : `${time(problem.first)}\u2013${time(problem.last)}`;
}

/** One sentence: what happened, what it cost, whether it is fixed. */
export function problemLine(problem: Problem): string {
  return `- **${whenText(problem)}** ${capital(problem.text)}; it cost ${problem.cost}; ${problem.outcome}.`;
}

/** One cause in one sentence: what happened (and when, for a drop or a restart), what it cost, what happens next. */
export function causeLine(cause: CauseFact): string {
  const when = cause.timed ? `**${time(cause.first) === time(cause.last) ? time(cause.first) : `${time(cause.first)}\u2013${time(cause.last)}`}** ` : '';
  return `- ${when}${capital(cause.text)}. Cost: ${cause.cost}; ${cause.outcome}.`;
}

/** The lines of one cause, file by file, each with its first raw message. */
function causeDetail(facts: RunFacts, cause: CauseFact): string[] {
  const own = facts.problems.filter((problem) => !problem.routine && problem.cause === cause.kind);
  const lines = own.flatMap((problem) => {
    const raw = problem.details.slice(0, MAX_RAW_PER_PROBLEM).map((line) => `    - ${escapeRaw(clip(line, MAX_RAW_CHARS))}`);
    const more = problem.details.length - raw.length;
    const rest = more > 0 ? [`    - \u2026 and ${String(more)} more like it in [night.log](night.log)`] : [];
    return [`  - ${escapeRaw(`${whenText(problem)} ${capital(problem.text)}; ${problem.outcome}`)}.`, ...raw, ...rest];
  });
  return [`- **${escapeRaw(capital(cause.text))}**`, ...lines];
}

function wentWrongLines(facts: RunFacts, words: ReporterWords): string[] {
  if (facts.causes.length === 0) return ['Nothing went wrong that the records show.'];
  const shown = facts.causes.slice(0, MAX_CAUSES).map(causeLine);
  const rest = facts.causes.length - shown.length;
  const more = rest > 0 ? [`- \u2026 and ${plural(rest, 'smaller cause')}, in the details below.`] : [];
  return [...intro(words.wentWrong), ...shown, ...more, ...details('File by file', facts.causes.flatMap((cause) => causeDetail(facts, cause)))];
}

// ---- working as designed -------------------------------------------------------------------------------------------

function routineLines(facts: RunFacts): string[] {
  if (facts.routine.length === 0) return [`Nothing to count this ${facts.runWord}.`];
  return facts.routine.map((item) => `- ${capital(item.text)}.`);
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

/** The gate in a word or two, with its mark: ✅ passed, ❌ failed, ⏳ not finished. */
function gateMark(file: FileFact): string {
  const state = file.gate?.state;
  if (state === undefined) return '\u2754';
  if (state === 'passed') return '\u2705';
  return state === 'failed' ? '\u274c' : '\u23f3';
}

/** What a pull request's gate says, when it is not a pass: a pass needs no words beside its ✅. */
function gateWords(file: FileFact): string {
  const state = file.gate?.state;
  if (state === 'passed') return '';
  if (state === undefined) return '; gate not read';
  return state === 'failed' ? '; gate failed (Needs you)' : `; gate ${state}`;
}

/** The rules the fixed pull requests fix, over all of them: `“Name” ×7, “Other” ×2`. */
function allRules(files: readonly FileFact[]): string {
  const counts = new Map<string, number>();
  for (const file of files) for (const rule of file.rules) counts.set(rule.name, (counts.get(rule.name) ?? 0) + rule.count);
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => `\u201c${name}\u201d \u00d7${String(count)}`)
    .join(', ');
}

/** One line per pull request; the proof, the gate, the rules, the issues and the commits of each wait in the details. */
function doneLines(facts: RunFacts): string[] {
  const prs = facts.files.filter((file) => file.prNumber !== undefined);
  if (prs.length === 0) return [`No pull requests this ${facts.runWord}.`];
  const lines: string[] = [];
  const proof: string[] = [];
  const repoCount = new Set(prs.map((file) => file.repo)).size;
  for (const file of prs) {
    const issues = Math.max(file.issueKeys.length - file.notFixed, 0);
    const approved = file.approved.length === 0 ? '' : `; ${plural(file.approved.length, 'planted bug')} approved by a person`;
    lines.push(`- ${gateMark(file)} ${prRef(file)} \`${file.file}\`${repoCount > 1 ? ` (${shortRepo(file.repo)})` : ''}: ${plural(issues, 'issue')} fixed${gateWords(file)}${approved}.`);
    const rules = rulesText(file);
    const shared = sharedReason(file.approved) !== undefined;
    const commits = file.commits.map((commit) => `${commit.task === 'A' ? 'tests' : 'fix'} \`${sha(commit.sha)}\``);
    const issueLines = file.issues.map((issue) => `  - ${issue.line === undefined ? '' : `line ${String(issue.line)}: `}${escapeRaw(issue.message)}`);
    proof.push(
      `- **#${String(file.prNumber)}** \`${file.file}\`${rules === '' ? '' : `: ${rules}`}`,
      `  - Proof: ${proofText(file) || 'no planted bugs recorded'}.`,
      `  - ${gateText(file)}.`,
      ...approvedLines(file).map((line) => `  ${line}`),
      ...file.approved.map((note) => `    ${shared ? `- \`${note.description}\`` : mutantLine(note)}`),
      ...issueLines,
      ...(commits.length === 0 ? [] : [`  - Commits: ${commits.join(', ')}.`]),
    );
  }
  const fixedRules = allRules(prs.filter((file) => fileCause(file) === undefined));
  const rules = fixedRules === '' ? [] : [`The rules the green pull requests fix: ${fixedRules}.`, ''];
  return [...lines, ...details('The rules, the proof, the gate, the issues and the commits of each pull request', [...rules, ...proof])];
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
    `${idle === 0 ? 'Every hour had work in it' : `Nothing ran in ${plural(idle, 'hour')}`}: the table has each one.`,
    ...details('The table', [
      ...rows,
      '',
      'From events.jsonl: issues read are SonarQube issue searches (by the Scout, by Tirion and with each gate read), rules read are Tirion\u2019s show_rule calls.',
    ]),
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
  // The weakest spot is under Suggestions; the five weakest wait in the details.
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

/** The pull requests a person reviews and merges: fixed, and no gate that failed. */
function reviewable(facts: RunFacts): FileFact[] {
  return facts.files.filter((file) => file.prNumber !== undefined && ['pr_ready', 'gate_pending', 'fixed'].includes(file.status) && file.gate?.state !== 'failed');
}

/** The pull requests whose gate fails: a person closes each, or adds the test. */
function failedGates(facts: RunFacts): FileFact[] {
  return facts.files.filter((file) => fileCause(file) === 'gate_failed');
}

/** What the crew does next run with the files it did not finish, by cause: none of them is a to-do for a person. */
const NEXT_RUN_GROUPS: readonly { readonly causes: readonly string[]; readonly words: (count: number) => string }[] = [
  { causes: ['clock'], words: (count) => `the ${String(count)} the clock stopped` },
  { causes: ['network'], words: (count) => `the ${String(count)} lost to the network` },
  { causes: ['stryker_failed', 'not_proven', 'gave_up'], words: (count) => `the ${String(count)} it gave up on` },
  { causes: ['stopped', 'unfinished', 'refused'], words: (count) => `the ${String(count)} ${count === 1 ? 'other' : 'others'}` },
];

/** One short line on what happens next run, without a person, to the files the crew did not finish. */
function nextRunLine(facts: RunFacts): string[] {
  const count = (causes: readonly string[]): number => facts.files.filter((file) => causes.includes(fileCause(file) ?? '')).length;
  const again = NEXT_RUN_GROUPS.map((group) => ({ group, count: count(group.causes) }))
    .filter((item) => item.count > 0)
    .map((item) => item.group.words(item.count));
  const refused = count(['nothing_to_prove']);
  const parts = [
    ...(again.length === 0 ? [] : [`the Scout can retry ${listText(again)}`]),
    ...(refused === 0 ? [] : [`the ${String(refused)} with nothing to prove ${refused === 1 ? 'stays refused unless its' : 'stay refused unless their'} code changes`]),
  ];
  const files = facts.files.filter((file) => [...NEXT_RUN_GROUPS.flatMap((group) => group.causes), 'nothing_to_prove'].includes(fileCause(file) ?? '')).length;
  return parts.length === 0 ? [] : ['', `Not for you: of the ${plural(files, 'file')} left unfinished, ${parts.join('; ')}.`];
}

/** Each file's planted bugs that wait for a person, each with the Prover's reason (said once when they share it). */
function waitingDetails(facts: RunFacts): string[] {
  return facts.files.flatMap((file) => {
    const open = openWaiting(file);
    if (open.length === 0) return [];
    const shared = sharedReason(open);
    const head = `- **\`${file.file}\`**${inRepo(file.repo)}: ${plural(open.length, 'planted bug')}${shared === undefined ? '' : `; ${escapeRaw(shared.prover)}`}`;
    return [head, ...open.map((note) => `  ${shared === undefined ? mutantLine(note) : `- \`${note.description}\``}`)];
  });
}

function needsYouLines(facts: RunFacts): string[] {
  const lines: string[] = [];
  const lists: string[] = [];
  const prs = reviewable(facts);
  if (prs.length > 0) lines.push(`- Review and merge ${listText(prs.map(prRef))}; the crew never merges.`);
  if (facts.waitingMutants > 0) {
    lines.push(
      `- Decide on ${plural(facts.waitingMutants, 'planted bug')} in ${plural(facts.waitingFiles, 'file')} that the tests cannot catch (\`npm run approve\`); the details below give the Prover's reason for every one.`,
    );
    lists.push(...details(`The ${plural(facts.waitingMutants, 'planted bug')} waiting for you, with the Prover's reasons`, waitingDetails(facts)));
  }
  for (const file of failedGates(facts)) {
    const why = file.gateFinding === undefined ? 'its SonarQube gate fails' : `its SonarQube gate fails on ${file.gateFinding}`;
    lines.push(`- Close ${prRef(file)} (\`${file.file}\`), or add the test: ${why}.`);
  }
  const decided = facts.files.filter((file) => file.waiting.length > 0 && openWaiting(file).length === 0);
  for (const file of decided) {
    lists.push(...details(`Decided since the ${facts.runWord}: ${plural(file.waiting.length, 'planted bug')} in ${file.file}`, file.waiting.map(mutantLine)));
  }
  const next = nextRunLine(facts);
  if (lines.length === 0) return ['Nothing. Have a coffee.', ...next, ...lists];
  // One count and one time, said once: no sentence of the Reporter's before it to say them again.
  return [`${capital(plural(facts.needsYouItems, 'thing'))}, about ${String(facts.needsYouMinutes)} minutes in all:`, '', ...lines, ...next, ...lists];
}

// ---- the footer ----------------------------------------------------------------------------------------------------

function costLines(facts: RunFacts): string[] {
  const { cost } = facts;
  const agents = Object.entries(cost.agentUsd).map(([agent, value]) => `the ${capital(agent)} agent ${money(value)} (${plural(cost.agentCalls[agent] ?? 0, 'call')})`);
  return [
    `Cost: ${money(cost.totalUsd)} in all: Tirion ${money(cost.tirionUsd)} (${plural(cost.writerRuns, 'Writer run')}), ${agents.length === 0 ? 'no agent calls' : agents.join(', ')}. ` +
      `Tirion's own savings: ${cost.savingsUsd === undefined ? 'not reported' : money(cost.savingsUsd)}.`,
  ];
}

function timeLine(facts: RunFacts): string {
  const gapFrom = facts.longestGapFrom === undefined || facts.longestGapMs < 60_000 ? '' : ` (from ${time(facts.longestGapFrom)})`;
  const down = facts.downMs >= 60_000 ? `; down ${durationText(facts.downMs)} between a stop and the pick-up` : '';
  return `Active ${durationText(facts.activeMs)} of the ${durationText(facts.ranMs)} it ran unattended; longest quiet gap ${durationText(facts.longestGapMs)}${gapFrom}${down}.`;
}

function footerLines(facts: RunFacts): string[] {
  return [...section(facts, ['cost'], () => costLines(facts)), ...section(facts, [], () => [timeLine(facts)]), NEXT_RUN].map((line) => `- ${line}`);
}

function intro(text: string | undefined): string[] {
  return text === undefined || text.trim() === '' ? [] : [text.trim(), ''];
}

/** `A run on o/cron and o/actual · Sat 19 Dec 2026, 07:03–13:05 IST · night.log · graveyard-shift abc1234`. */
function whereLine(facts: RunFacts): string {
  const repos = facts.repos.map(shortRepo);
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
    `**${comicTitle(facts)}**`,
    '',
    // Numbered: the panels' list stays apart from the summary's list below it.
    ...comicPanels(facts, words).map((line, index) => `${String(index + 1)}. ${line}`),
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
    '## \ud83d\udd01 Working as designed',
    '',
    ...section(facts, ['problems'], () => routineLines(facts)),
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
  lines.push(`**${comicTitle(facts)}**`, ...comicPanels(facts, words));
  lines.push(...section(facts, ['files', 'hours', 'restarts'], () => summaryLines(facts)).map((line) => `\u2022 ${line}`));
  // The costliest causes the lines below do not already say (the planted bugs and the failed gates are under 🙋 and ❌).
  lines.push(
    ...section(facts, ['problems'], () =>
      discordCauses(facts).map((cause) => `\u26a0\ufe0f ${causeLine(cause).slice(2).replace(/; [^;]*\.$/, '.')}`),
    ),
  );
  lines.push(...section(facts, ['files'], () => discordPullRequests(facts)));
  if (facts.waitingMutants > 0) {
    lines.push(`\ud83d\ude4b ${plural(facts.waitingMutants, 'planted bug')} in ${plural(facts.waitingFiles, 'file')} ${facts.waitingMutants === 1 ? 'waits' : 'wait'} for your decision (npm run approve)`);
  }
  if (lines.length > DISCORD_MAX_LINES) {
    const kept = lines.slice(0, DISCORD_MAX_LINES - 1);
    kept.push(`\u2026 and ${plural(lines.length - kept.length, 'more line')} in morning-report.md`);
    return kept.join('\n');
  }
  return lines.join('\n');
}

/** The costliest causes the Discord message names: the planted bugs and the failed gates have their own lines. */
function discordCauses(facts: RunFacts): CauseFact[] {
  return facts.causes.filter((cause) => cause.kind !== 'waiting' && cause.kind !== 'gate_failed').slice(0, DISCORD_CAUSES);
}

/** The pull requests by their gate: the passed ones on one line, each failed or unfinished one on its own. */
function discordPullRequests(facts: RunFacts): string[] {
  const prs = facts.files.filter((file) => file.prNumber !== undefined);
  const link = (file: FileFact): string => (file.prUrl === undefined ? `#${String(file.prNumber)}` : `[#${String(file.prNumber)}](<${file.prUrl}>)`);
  const passed = prs.filter((file) => file.gate?.state === 'passed');
  const repos = [...new Set(passed.map((file) => file.repo))];
  const byRepo = repos.map((repo) => `${passed.filter((file) => file.repo === repo).map(link).join(', ')}${repo === '' ? '' : ` (${repo.split('/').at(-1) ?? repo})`}`);
  const lines = passed.length === 0 ? [] : [`\u2705 Gate passed: ${byRepo.join('; ')}`];
  for (const file of prs.filter((item) => item.gate?.state !== 'passed')) {
    const state = file.gate?.state;
    const mark = state === 'failed' ? '\u274c' : '\u23f3';
    const gate = file.gate === undefined ? 'gate not read' : `gate ${state === 'failed' ? 'failed' : `not finished (${file.gate.state})`} at ${sha(file.gate.sha)}`;
    const why = state === 'failed' && file.gateFinding !== undefined ? `, on ${file.gateFinding}: close it, or add the test` : '';
    lines.push(`${mark} ${link(file)} ${file.file}: ${gate}${why}`);
  }
  return lines;
}

// ---- the voice note ------------------------------------------------------------------------------------------------

/** How the Reporter opens the voice note on a night; a daytime run opens with "Hello" (only a night says good morning). */
export const VOICE_OPENING = "Good morning, this is the Graveyard Shift's Reporter.";

/** What each line of the voice note is about. */
export type VoiceTopic = 'opening' | 'start' | 'fixes' | 'tests' | 'gates' | 'hardest' | 'needs' | 'needsDetail' | 'signoff';

/**
 * The order lines are left out in when the note runs past 45 seconds, the least important first. The opening, the fixes
 * and what needs you are not in it: they are never left out.
 */
export const VOICE_DROP_ORDER: readonly VoiceTopic[] = ['signoff', 'start', 'needsDetail', 'tests', 'gates', 'hardest'];

/** One line of the voice note, which the Reporter reads in one voice. */
export interface VoiceLine {
  readonly topic: VoiceTopic;
  readonly text: string;
  /** Never left out: the opening, the fixes, what needs you. */
  readonly keep: boolean;
  /** Of the other lines, the one with the highest rank is left out first. */
  readonly drop: number;
  /** For a line that is never left out: what it says, with no number, if its numbers fail the check. */
  readonly plain?: string;
}

/** Spoken, not read: no markdown, `min` said in full, `#3` said as a number. */
function spoken(text: string): string {
  return text
    .replaceAll(/[`*_]/g, '')
    .replaceAll(/(\d) min\b/g, '$1 minutes')
    .replaceAll(/#(\d+)/g, 'number $1')
    .replaceAll(/\s+/g, ' ')
    .trim();
}

function fixesSay(facts: RunFacts): string {
  if (facts.fixedIssues === 0) return `Nothing the crew fixed this ${facts.runWord} can be merged yet.`;
  return facts.pullRequests === 0
    ? `The crew fixed ${plural(facts.fixedIssues, 'SonarQube issue')}.`
    : `The crew fixed ${plural(facts.fixedIssues, 'SonarQube issue')} in ${plural(facts.pullRequests, 'pull request')}.`;
}

function testsSay(facts: RunFacts): string | undefined {
  const { testsBefore: before, testsAfter: after } = facts;
  if (before === undefined || after === undefined) return undefined;
  const afterText = after.total === before.total ? String(after.caught) : `${String(after.caught)} of ${String(after.total)}`;
  return `The tests caught ${String(before.caught)} of ${String(before.total)} planted bugs before the crew's new tests, and ${afterText} after.`;
}

function gatesSay(facts: RunFacts): string | undefined {
  if (facts.openedPullRequests === 0) return undefined;
  const failed = facts.gatesFailed.length === 0 ? '' : `, and failed on ${listText(facts.gatesFailed.map((number) => `pull request ${String(number)}`))}`;
  return `SonarQube's quality gate passed on ${String(facts.gatesPassed)} of ${plural(facts.openedPullRequests, 'pull request')}${failed}.`;
}

/** The hardest part, as the comic strip's panel says it. */
function hardestSay(facts: RunFacts): string | undefined {
  const cause = hardestCause(facts);
  if (cause === undefined) return undefined;
  const network = facts.network;
  const span = network === undefined ? 0 : Date.parse(network.to) - Date.parse(network.from);
  const hard =
    cause.kind === 'network' && network !== undefined && span >= 60_000
      ? `the network was down for ${durationText(span)}${network.lostFiles.length === 0 ? '' : ` and cost ${plural(network.lostFiles.length, 'file')}`}`
      : (withoutAsides(cause.text).split(':')[0] ?? '');
  return `The hard part: ${hard}.`;
}

function needsSay(facts: RunFacts): string {
  if (facts.needsYouItems === 0) return 'Nothing needs you this morning.';
  return `${capital(plural(facts.needsYouItems, 'thing'))} ${facts.needsYouItems === 1 ? 'needs' : 'need'} you, about ${String(facts.needsYouMinutes)} minutes.`;
}

/** The things that need you one by one, as the short version names them. */
function needsDetailSay(facts: RunFacts): string | undefined {
  const prs = reviewable(facts).length;
  const gates = failedGates(facts).map((file) => `pull request ${String(file.prNumber ?? '')}`);
  const items: string[] = [];
  if (prs > 0) items.push(`${plural(prs, 'pull request')} to review and merge`);
  if (facts.waitingMutants > 0) items.push(`${plural(facts.waitingMutants, 'planted bug')} in ${plural(facts.waitingFiles, 'file')} to decide on`);
  if (gates.length > 0) items.push(`${listText(gates)}, whose gate fails, to close or finish`);
  return items.length === 0 ? undefined : `That is ${listText(items)}.`;
}

/**
 * The voice note's script: the Reporter reads it all in one voice, with the numbers of the short version. It opens
 * with the greeting, says what was fixed and what needs you (never left out), and in between when the crew started,
 * the tests, the gates and the hardest part. Over VOICE_MAX_WORDS (about 45 seconds at 170 words a minute), the least
 * important lines go first; the recording itself leaves out more if it still runs long.
 */
export function voiceLines(facts: RunFacts): VoiceLine[] {
  const rank = (topic: VoiceTopic): number => VOICE_DROP_ORDER.length - VOICE_DROP_ORDER.indexOf(topic);
  const filesWhy = facts.unknown?.files;
  const unknown = filesWhy === undefined ? undefined : `I could not work out ${FACT_PART_WORDS.files}: the written report says why.`;
  const said = (render: () => string | undefined): string | undefined => {
    try {
      return render();
    } catch (error) {
      return `A line could not be worked out: ${whyOf(error)}.`;
    }
  };
  const night = facts.runWord === 'night';
  const lines: { topic: VoiceTopic; text: string | undefined; plain?: string }[] = [
    { topic: 'opening', text: night ? VOICE_OPENING : "Hello, this is the Graveyard Shift's Reporter." },
    { topic: 'start', text: `The crew clocked in at ${time(facts.startedAt)} on ${listText(facts.repos.map(shortRepo)) || 'no repo'}.` },
    { topic: 'fixes', text: unknown ?? said(() => fixesSay(facts)), plain: 'What the crew fixed is in the written report.' },
    { topic: 'tests', text: unknown === undefined ? said(() => testsSay(facts)) : undefined },
    { topic: 'gates', text: unknown === undefined ? said(() => gatesSay(facts)) : undefined },
    { topic: 'hardest', text: facts.unknown?.problems === undefined ? said(() => hardestSay(facts)) : undefined },
    {
      topic: 'needs',
      text: unknown === undefined ? said(() => needsSay(facts)) : 'What needs you could not be worked out either: the written report says why.',
      plain: 'What needs you is in the written report.',
    },
    { topic: 'needsDetail', text: unknown === undefined ? said(() => needsDetailSay(facts)) : undefined },
    { topic: 'signoff', text: `The written report has every detail. Have a good ${night ? 'morning' : 'day'}.` },
  ];
  let voice: VoiceLine[] = lines.flatMap(({ topic, text, plain }) => {
    if (text === undefined) return [];
    const keep = !VOICE_DROP_ORDER.includes(topic);
    return [{ topic, text: spoken(text), keep, drop: keep ? 0 : rank(topic), ...(plain === undefined ? {} : { plain }) }];
  });
  const words = (kept: readonly VoiceLine[]): number => kept.reduce((sum, line) => sum + line.text.split(' ').length, 0);
  for (const topic of VOICE_DROP_ORDER) {
    if (words(voice) <= VOICE_MAX_WORDS) break;
    voice = voice.filter((line) => line.topic !== topic);
  }
  return voice;
}

/** The voice note's script as one text, in order. */
export function voiceScript(facts: RunFacts): string {
  return voiceLines(facts)
    .map((line) => line.text)
    .join(' ');
}
