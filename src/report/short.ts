// The short version of the morning report (docs/morning-report.md): one set of lines, said the same way in Discord, in
// the email, at the top of morning-report.md and in the voice note, always in one order:
//
//   1. "Good morning. Here is what happened while you were asleep.", with the date, the times and the repos under it;
//   2. ✅ Done; 3. ⚠️ What went wrong (never cut to make room: its 3 costliest causes); 4. 🙋 Needs you, with the time;
//   5. 🕐 Every hour (a row of squares per tool); 6. 🎞️ The night in 4 panels; 7. a small footer.
//
// At most 3 bullets in a section, each one line. Every number comes from the facts (src/report/facts.ts); the Reporter
// agent's words (src/roles/reporter.ts) only replace the comic strip's plain panels, and a best-fix panel about a pull
// request that is not ready never stands.
import { DISCORD_MAX_CHARS, DISCORD_MAX_EMBED_TOTAL, DISCORD_MAX_FIELDS, DISCORD_MAX_FIELD_VALUE, type DiscordEmbed } from '../tools/discord.ts';
import { durationText } from '../workflow/clock.ts';
import { type CauseFact, type CostFact, FACT_PART_WORDS, type FileFact, type MissedByCi, PULL_REQUEST_CAUSES, type RunFacts, fileCause, whyOf } from './facts.ts';
import { hhmmIn, spanText } from './when.ts';

// ---- the Reporter's words and the comic strip ----------------------------------------------------------------------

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
  /** One sentence in the crew's voice: what was fixed and what needs a person (kept in the full report's details). */
  readonly headline: string;
  /** The comic strip; the facts-only panels when the Reporter gave none. */
  readonly comic?: ComicPanels;
  /** One sentence before the list of what went wrong (in the full report's details). */
  readonly wentWrong?: string;
  readonly suggestions?: readonly string[];
  /** One closing line. */
  readonly signoff?: string;
}

/** At most this many bullets in a section of the short version, each one line. */
export const SHORT_MAX_BULLETS = 3;

export function plural(count: number, word: string, many = `${word}s`): string {
  return `${String(count)} ${count === 1 ? word : many}`;
}

export function money(value: number): string {
  return `$${value.toFixed(2)}`;
}

/** The provider name Tirion and Claude Code use for the Claude Code provider, which runs on our Team plan. */
const TEAM_PLAN = 'claude_code';

/** What the cost lines say about the amounts: the short words after the amount, and a sentence for the details. */
export interface CostWords {
  /** `, all of it estimates: Tirion and the agents ran on our Team plan`, said right after the amount. */
  readonly short: string;
  /** The same, as a sentence of its own. */
  readonly sentence: string;
}

/**
 * Which amounts are estimates, from where Tirion said each Writer run ran (its own stream) and where the agents ran.
 * Tirion's amounts are always its own estimates; where a Writer run did not say its provider, the words hold either way.
 * Undefined when neither ran on the Team plan: the amount is said alone. An amount is never called a charge.
 */
export function costWords(cost: CostFact): CostWords | undefined {
  const agents = Object.keys(cost.agentCalls).length > 0;
  const agentsPlan = cost.agentsOn === TEAM_PLAN;
  const named = Object.keys(cost.tirionOn ?? {});
  const tirion = cost.writerRuns > 0;
  const tirionPlan = tirion && named.length > 0 && named.every((provider) => provider === TEAM_PLAN);
  const unsaid = tirion && (named.length === 0 || named.includes(''));
  const others = named.filter((provider) => provider !== TEAM_PLAN && provider !== '');
  if (tirionPlan && (agentsPlan || !agents)) {
    const who = agents ? 'Tirion and the agents' : 'Tirion';
    const how = agents ? 'Tirion on its Claude Code provider, the agents through Claude Code' : 'on its Claude Code provider';
    return { short: `, all of it estimates: ${who} ran on our Team plan`, sentence: `All of it is estimates: ${who} ran on our Team plan (${how}).` };
  }
  if (agentsPlan && !tirion) {
    return { short: ', all of it estimates: the agents ran on our Team plan', sentence: 'All of it is estimates: the agents ran on our Team plan, through Claude Code.' };
  }
  if (agentsPlan && unsaid) {
    return {
      short: ", all of it estimates: the agents ran on our Team plan, and Tirion's runs did not say which provider they used",
      sentence: "All of it is estimates: the agents ran on our Team plan through Claude Code, and Tirion's amounts are its own estimates (its runs did not say which provider they used).",
    };
  }
  if (agentsPlan) {
    const where = `its ${listText(others)} provider`;
    return {
      short: `: the agents' part is an estimate (they ran on our Team plan), and Tirion ran on ${where}`,
      sentence: `The agents' part is an estimate: they ran on our Team plan, through Claude Code. Tirion ran on ${where}.`,
    };
  }
  if (tirionPlan) {
    return { short: ": Tirion's part is an estimate (it ran on our Team plan)", sentence: "Tirion's part is an estimate: it ran on our Team plan, on its Claude Code provider." };
  }
  return undefined;
}

/** `HH:MM` in the run's own zone (`RunFacts.timeZone`), never the machine's. */
export function time(iso: string, zone: string): string {
  return hhmmIn(new Date(iso), zone);
}

/** `repo` for `github.com/owner/repo`. */
export function shortRepo(repo: string): string {
  return repo.split('/').at(-1) ?? repo;
}

export function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** `a`, `a and b`, `a, b and c`. */
export function listText(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`;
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
  const needs = facts.needsYouItems === 0 ? 'nothing needs you' : `${plural(facts.needsYouItems, 'thing')} ${facts.needsYouItems === 1 ? 'needs' : 'need'} you, about ${facts.needsYouTime}`;
  // The clock's line as the facts say it: part-way means started (`1 file part-way and 9 not started`).
  const clock = facts.causes.find((cause) => cause.kind === 'clock');
  const late = clock === undefined ? '' : `; ${clock.text}`;
  return { headline: `${opening}${rough}${fixed}, and ${needs}${late}.${networkSentence(facts)}`, suggestions: safeSuggestions(facts) };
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
export function safeSuggestions(facts: RunFacts): string[] {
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

/** The cause the hardest moment is about: the first one with a time (a network drop, a restart), else the costliest. */
export function hardestCause(facts: RunFacts): CauseFact | undefined {
  return facts.causes.find((cause) => cause.timed) ?? facts.causes.find((cause) => cause.kind !== 'waiting') ?? facts.causes[0];
}

/** `05:31–06:06` for a cause with a time span, `05:31` for a moment. */
export function spanOf(from: string, to: string, zone: string): string {
  return time(from, zone) === time(to, zone) ? time(from, zone) : `${time(from, zone)}\u2013${time(to, zone)}`;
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

function hardestPanel(facts: RunFacts): string {
  const cause = hardestCause(facts);
  if (cause === undefined) return 'Nothing went wrong that the records show.';
  const network = facts.network;
  if (cause.kind === 'network' && network !== undefined) {
    const span = Date.parse(network.to) - Date.parse(network.from);
    const lost = network.lostFiles.length === 0 ? '' : ` and took ${plural(network.lostFiles.length, 'file')} with it`;
    const what = span < 60_000 ? 'The network dropped for a moment' : `The network went dark for ${durationText(span)}${lost}`;
    return `${what}${network.cameBack ? '; I stared at the wall until it came back' : ', and it was still down at the end'}.`;
  }
  return `${capital(withoutAsides(cause.text))}.`;
}

/** The time a panel is about, shown before it in bold. */
function hardestTag(facts: RunFacts): string {
  const cause = hardestCause(facts);
  if (cause === undefined) return '';
  if (cause.kind === 'network' && facts.network !== undefined) return spanOf(facts.network.from, facts.network.to, facts.timeZone);
  return cause.first === '' ? '' : spanOf(cause.first, cause.last, facts.timeZone);
}

function bestFixFile(facts: RunFacts): FileFact | undefined {
  const best = facts.bestFix;
  return best === undefined ? undefined : facts.files.find((file) => file.prNumber === best.prNumber && file.repo === best.repo && file.file === best.file);
}

function bestFixTag(facts: RunFacts): string {
  const best = facts.bestFix;
  if (best === undefined) return '';
  return `${facts.repos.length > 1 && best.repo !== '' ? `${shortRepo(best.repo)} ` : ''}#${String(best.prNumber)}`;
}

function bestFixPanel(facts: RunFacts): string {
  if (facts.unknown?.files !== undefined) return 'Could not work out the best fix: the report says why below.';
  const file = bestFixFile(facts);
  if (file === undefined) return `No pull request is ready to merge this ${facts.runWord}, so no best fix.`;
  const issues = Math.max(file.issueKeys.length - file.notFixed, 0);
  const name = file.file.split('/').at(-1) ?? file.file;
  const { before, afterTests } = file;
  let tests = '';
  if (before !== undefined && afterTests !== undefined && afterTests.caught > before.caught) {
    tests = `; the tests went from catching ${String(before.caught)} of ${String(before.total)} planted bugs to ${String(afterTests.caught)}`;
  } else if (before !== undefined && before.total > 0 && before.caught === before.total) {
    tests = `; the tests already caught all ${plural(before.total, 'planted bug')}`;
  }
  return `${capital(plural(issues, 'SonarQube issue'))} fixed in \`${name}\`${tests}, and it is ready to merge.`;
}

function handoverPanel(facts: RunFacts): string {
  if (facts.unknown?.files !== undefined) return 'What needs you could not be worked out: the report says why below.';
  if (facts.needsYouItems === 0) return 'Nothing needs you. Have a coffee.';
  const ready = facts.readyPullRequests;
  const prs = ready === 0 ? '' : `${capital(plural(ready, 'pull request'))} ${ready === 1 ? 'is' : 'are'} ready. I never merge, so the button is yours; `;
  return `${prs}${prs === '' ? capital(plural(facts.needsYouItems, 'thing')) : plural(facts.needsYouItems, 'thing')} ${facts.needsYouItems === 1 ? 'needs' : 'need'} you, about ${facts.needsYouTime}.`;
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
    start: panel(() => `I clocked in on ${repos}${list}.`),
    hardest: panel(() => hardestPanel(facts)),
    bestFix: panel(() => bestFixPanel(facts)),
    handover: panel(() => handoverPanel(facts)),
  };
}

/** `The night in 4 panels` (or `The run in 4 panels`). */
export function comicTitle(facts: RunFacts): string {
  return `The ${facts.runWord} in ${String(COMIC_PANELS.length)} panels`;
}

/** A panel's own words without the time or pull request it starts with: the report shows that tag before it. */
export function panelWords(text: string): string {
  // A leading time (`00:12:`), or a pull request with a colon after it (`#6 in hono:`); `#7 fails its gate` keeps its #7.
  const plain = text.replace(/^\s*(?:\d{1,2}:\d{2}(?:\s*[\u2013-]\s*\d{1,2}:\d{2})?\s*[:\u00b7,-]?|(?:[\w.-]+ )?#\d+(?: in [\w.-]+)?\s*[:\u00b7-])\s*/, '');
  return capital(plain.trim());
}

/**
 * The best-fix panel names only the ready pull request the facts picked: a panel that names another pull request (by
 * number, or by a file whose pull request is not ready), or any when none is ready, gives way to the facts-only panel.
 */
export function bestFixStands(facts: RunFacts, text: string): boolean {
  const named = [...text.matchAll(/#(\d+)/g)].map((match) => Number(match[1]));
  const best = facts.bestFix;
  if (best === undefined) return named.length === 0 && !/\bready\b/.test(text);
  if (named.some((number) => number !== best.prNumber)) return false;
  const notReady = facts.files.filter((file) => file.prNumber !== undefined && !file.ready).map((file) => file.file.split('/').at(-1) ?? file.file);
  return !notReady.some((name) => name !== '' && text.includes(name));
}

/** The panels, checked: the Reporter's when they stand, else the facts-only ones. */
export function checkedComic(facts: RunFacts, words: ReporterWords): ComicPanels {
  const plain = factsOnlyComic(facts);
  const comic = words.comic;
  if (comic === undefined) return plain;
  return { ...comic, bestFix: bestFixStands(facts, comic.bestFix) ? comic.bestFix : plain.bestFix };
}

/** The 4 panels: emoji, name, the time or pull request each is about, and its words. */
export interface Panel {
  readonly emoji: string;
  readonly label: string;
  readonly tag: string;
  readonly text: string;
}

export function comicOf(facts: RunFacts, words: ReporterWords): Panel[] {
  const comic = checkedComic(facts, words);
  const tags: Record<keyof ComicPanels, string> = {
    start: time(facts.startedAt, facts.timeZone),
    hardest: hardestTag(facts),
    bestFix: bestFixTag(facts),
    handover: time(facts.endedAt, facts.timeZone),
  };
  return COMIC_PANELS.map((panel) => ({ emoji: panel.emoji, label: panel.label, tag: tags[panel.key], text: withoutTag(panelWords(comic[panel.key]), tags[panel.key]) }));
}

/** The words without the tag they repeat (`Actual #6 fixed …` under the tag `actual #6`). */
function withoutTag(text: string, tag: string): string {
  if (tag === '' || !text.toLowerCase().startsWith(tag.toLowerCase())) return text;
  const rest = text.slice(tag.length).replace(/^[\s:\u00b7,-]+/, '');
  return rest === '' ? text : capital(rest);
}

// ---- the short version ---------------------------------------------------------------------------------------------

/** One bullet: in markdown (links to the pull requests), and as the voice note says it. */
export interface ShortItem {
  readonly md: string;
  readonly say: string;
}

/** One pull request for the link lists, by repo. */
export interface PullRequestLink {
  readonly repo: string;
  readonly number: number;
  readonly url?: string;
  /** Why it needs a look (`2 new SonarQube issues`), for those that do. */
  readonly note?: string;
}

/** One tool's row of squares: one per clock hour, 🟩 when it worked, ⬜ when it sat idle. */
export interface HourRow {
  readonly tool: string;
  /** Its count for the run, in words: `43 runs`. */
  readonly count: string;
  /** Its number in each hour, for the email's small table. */
  readonly perHour: readonly number[];
  readonly worked: readonly boolean[];
}

export interface ShortReport {
  readonly run: string;
  readonly night: boolean;
  /** `Good morning` or `Hello`. */
  readonly hello: string;
  /** `Here is what happened while you were asleep.` */
  readonly lead: string;
  /** `Tue 22 Dec 2026 · 00:12–06:59 IST · cron-parser, actual and hono` */
  readonly when: string;
  readonly done: readonly ShortItem[];
  readonly wentWrong: readonly ShortItem[];
  /** The causes past the 3 shown: they are in the full report. */
  readonly wentWrongMore: number;
  /** `about 2 h 30 min`; absent when nothing needs a person. */
  readonly needsTime?: string;
  readonly needs: readonly ShortItem[];
  /** The hours' labels: `00`, `01`, … */
  readonly hourLabels: readonly string[];
  readonly hours: readonly HourRow[];
  /** `00:00–06:59`: the span the squares cover. */
  readonly hoursSpan: string;
  readonly comicTitle: string;
  readonly panels: readonly Panel[];
  readonly footer: { readonly where: string; readonly restarts: string; readonly cost: string; readonly span: string; readonly rewrite?: string };
  /** The email's three big numbers. */
  readonly tiles: { readonly fixed: number; readonly ready: number; readonly gates: string };
  readonly testsLine?: string;
  readonly ready: readonly PullRequestLink[];
  readonly look: readonly PullRequestLink[];
  /** Pull requests whose checks had not finished at the newest reading. */
  readonly pending: readonly PullRequestLink[];
  /** The issues fixed in the pull requests that are ready to merge. */
  readonly readyIssues: number;
}

function prMd(file: Pick<FileFact, 'prNumber' | 'prUrl'>): string {
  const number = `#${String(file.prNumber ?? '?')}`;
  return file.prUrl === undefined ? number : `[${number}](${file.prUrl})`;
}

/**
 * A markdown link, `[text](url)`, its text kept: neither part may hold its own opening bracket, so each `[` or `(` is
 * scanned once, never again from the next one (SonarQube S8786).
 */
const MD_LINK = /\[([^[\]]+)\]\([^()]*\)/g;

/** The text with each markdown link replaced by its text. */
export function linkTexts(text: string): string {
  return text.replaceAll(MD_LINK, '$1');
}

/** Spoken, not read: no markdown or links, `min` and `h` said in full, `#3` said as a number. */
export function spoken(text: string): string {
  return linkTexts(text)
    .replaceAll(/[`*_\u201c\u201d"]/g, '')
    .replaceAll(/(\d) min\b/g, '$1 minutes')
    .replaceAll(/(\d) h\b/g, (_match, digit: string) => `${digit} ${digit === '1' ? 'hour' : 'hours'}`)
    .replaceAll(/#(\d+)/g, 'number $1')
    .replaceAll(/\s+/g, ' ')
    .trim();
}

function item(md: string, say = md): ShortItem {
  return { md, say: capital(spoken(say)) };
}

function doneItems(facts: RunFacts, readyIssues: number): ShortItem[] {
  if (facts.unknown?.files !== undefined) return [item(`Could not work out ${FACT_PART_WORDS.files}: the details say why.`)];
  const items: ShortItem[] = [];
  const ready = facts.readyPullRequests;
  if (facts.pullRequests > 0) {
    const issues = ready === facts.pullRequests ? readyIssues : facts.fixedIssues;
    const how = ready === facts.pullRequests ? ', ready to merge' : `; ${String(ready)} ready to merge, the rest with checks still running`;
    const text = `${plural(issues, 'SonarQube issue')} fixed** in ${plural(facts.pullRequests, 'pull request')}${how}`;
    items.push(item(`**${text}`, `${text}.`));
  } else if (facts.fixedIssues > 0) {
    const why = facts.kind === 'practice' ? 'practice mode opens none' : 'none was opened';
    items.push(item(`**${plural(facts.fixedIssues, 'SonarQube issue')} fixed**, with no pull requests (${why})`));
  } else {
    items.push(item(facts.openedPullRequests > 0 ? `Nothing fixed this ${facts.runWord} is ready to merge` : `Nothing fixed this ${facts.runWord}, so no pull requests`));
  }
  if (facts.openedPullRequests > 0) {
    const all = facts.gatesPassed === facts.openedPullRequests;
    const gate = all
      ? `SonarQube's quality gate passed on ${facts.openedPullRequests === 1 ? 'the 1 pull request' : facts.openedPullRequests === 2 ? 'both pull requests' : `all ${String(facts.openedPullRequests)} pull requests`}`
      : `SonarQube's quality gate passed on ${String(facts.gatesPassed)} of ${plural(facts.openedPullRequests, 'pull request')}`;
    items.push(item(gate));
  }
  const { testsBefore: before, testsAfter: after } = facts;
  if (before !== undefined && after !== undefined) {
    items.push(
      item(
        `Tests: ${String(before.caught)} of ${String(before.total)} planted bugs caught before, **${String(after.caught)} of ${String(after.total)}** after${missedWords(facts, true)}`,
        `The tests caught ${String(before.caught)} of ${String(before.total)} planted bugs before, and ${String(after.caught)} of ${String(after.total)} after${missedWords(facts, false)}.`,
      ),
    );
  }
  return items.slice(0, SHORT_MAX_BULLETS);
}

/**
 * The rest of the tests line when a pull request's newest reading has surviving-mutant issues: planted bugs CI found on
 * its changed lines that no test catches (`; then CI found 1 more on #3's changed lines that no test catches`), its pull
 * requests linked in markdown; nothing when CI found none.
 */
export function missedWords(facts: Pick<RunFacts, 'testsMissedByCi'>, link: boolean): string {
  const missed = facts.testsMissedByCi;
  if (missed === undefined || missed.prs.length === 0) return '';
  const pr = (entry: MissedByCi): string => {
    const number = `#${String(entry.prNumber)}`;
    return link && entry.prUrl !== undefined ? `[${number}](${entry.prUrl})` : number;
  };
  const [only] = missed.prs;
  const where = missed.prs.length === 1 && only !== undefined ? `${pr(only)}'s changed lines` : `the changed lines of ${listText(missed.prs.map(pr))}`;
  return `; then CI found ${String(missed.count)} more on ${where} that no test catches`;
}

/** One cause in one short line: plain words, links to its pull requests, no cost (the full report has it). */
function wentWrongItem(facts: RunFacts, cause: CauseFact): ShortItem {
  if (PULL_REQUEST_CAUSES.has(cause.kind)) {
    const files = facts.files.filter((file) => fileCause(file) === cause.kind);
    const text = cause.text.replaceAll(/#(\d+)/g, (match, number: string) => {
      const file = files.find((candidate) => candidate.prNumber === Number(number));
      return file === undefined ? match : prMd(file);
    });
    const say = cause.kind === 'check_failed' ? withoutWhy(withoutAsides(cause.text)) : withoutAsides(cause.text);
    return item(capital(text), `${capital(say)}.`);
  }
  if (cause.kind === 'network' && facts.network !== undefined) {
    const at = hardestTag({ ...facts, causes: [cause] });
    const text = capital(withoutAsides(cause.text));
    return item(`${at === '' ? '' : `**${at}** `}${text}`, `${text}.`);
  }
  const text = capital(withoutAsides(cause.text));
  return item(text, `${text}.`);
}

/** `the check “Tests” failed: “why”` said without the why: the voice note keeps to the check's name. */
function withoutWhy(text: string): string {
  return text.replaceAll(/ failed: \u201c[^\u201d]*\u201d/g, ' failed');
}

/** The pull requests that need a look, each with what a person does: fix, re-run, or close. */
function lookItem(facts: RunFacts): ShortItem | undefined {
  const files = facts.files.filter((file) => PULL_REQUEST_CAUSES.has(fileCause(file) ?? ''));
  if (files.length === 0) return undefined;
  const repo = (file: FileFact): string => (facts.repos.length > 1 && file.repo !== '' ? `${shortRepo(file.repo)} ` : '');
  const action = (file: FileFact): string => {
    const cause = fileCause(file);
    if (cause === 'new_issues') return 'fix or close';
    return cause === 'check_failed' ? 're-run or close' : 'add the test or close';
  };
  // Plain numbers: What went wrong and the link card already link each one, and the text stays under 2,000 characters.
  const md = files.map((file) => `${action(file)} ${repo(file)}#${String(file.prNumber ?? '?')}`).join(' \u00b7 ');
  const say = listText(files.map((file) => `${action(file)} ${repo(file)}#${String(file.prNumber ?? '?')}`));
  return item(capital(md), `${capital(say)}.`);
}

function needsItems(facts: RunFacts, ready: number): ShortItem[] {
  if (facts.unknown?.files !== undefined) return [item('What needs you could not be worked out: the details say why.')];
  const items: ShortItem[] = [];
  const review = facts.pullRequests;
  if (review > 0) {
    const pending = review - ready;
    const which = pending === 0 ? plural(review, 'pull request') : `${plural(review, 'pull request')} (${String(pending)} with checks still running)`;
    items.push(item(`Review and merge ${which}`, `Review and merge ${which}.`));
  }
  const look = lookItem(facts);
  if (look !== undefined) items.push(look);
  if (facts.waitingMutants > 0) {
    const text = `Decide on ${plural(facts.waitingMutants, 'planted bug')} in ${plural(facts.waitingFiles, 'file')}`;
    items.push(item(`${text}: \`npm run approve\``, `${text}.`));
  }
  return items.length === 0 ? [item('Nothing. Have a coffee.')] : items.slice(0, SHORT_MAX_BULLETS);
}

function hourRows(facts: RunFacts): HourRow[] {
  if (facts.hours.length === 0) return [];
  const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
  const tirion = facts.hours.map((hour) => hour.tirionRuns);
  const sonar = facts.hours.map((hour) => hour.issuesRead + hour.rulesRead + hour.gatesRead);
  const gates = facts.hours.map((hour) => hour.gatesRead);
  const agents = facts.hours.map((hour) => sum(Object.values(hour.agentCalls)));
  const gateReads = sum(gates);
  return [
    { tool: 'Tirion', count: plural(sum(tirion), 'run'), perHour: tirion, worked: facts.hours.map((hour) => hour.tirionRuns + hour.tirionMinutes > 0) },
    {
      tool: 'SonarQube',
      count: gateReads > 0 ? plural(gateReads, 'gate read') : plural(sum(sonar), 'read'),
      perHour: gateReads > 0 ? gates : sonar,
      worked: sonar.map((value) => value > 0),
    },
    { tool: 'Omega agents', count: plural(sum(agents), 'call'), perHour: agents, worked: agents.map((value) => value > 0) },
  ];
}

function restartsWords(facts: RunFacts): string {
  if (facts.restarts.length === 0) return 'no restarts';
  return `${plural(facts.restarts.length, 'restart')} (${facts.restarts.map((restart) => time(restart.stoppedAt ?? restart.pickedUpAt, facts.timeZone)).join(', ')})`;
}

function rewriteWords(facts: RunFacts): string | undefined {
  const rewrite = facts.rewrite;
  if (rewrite === undefined) return undefined;
  return `Written again at ${time(rewrite.at, facts.timeZone)} from the ${facts.runWord}'s records; first ${rewrite.firstSent ? 'sent' : 'written'} at ${time(rewrite.firstAt, facts.timeZone)}.`;
}

function linkOf(file: FileFact, note?: string): PullRequestLink {
  return { repo: shortRepo(file.repo), number: file.prNumber ?? 0, ...(file.prUrl === undefined ? {} : { url: file.prUrl }), ...(note === undefined ? {} : { note }) };
}

/** Why a pull request needs a look, in a few words, for the link lists. */
function lookNote(file: FileFact): string {
  const cause = fileCause(file);
  if (cause === 'new_issues') return plural(file.gate?.issues ?? 0, 'new SonarQube issue');
  if (cause === 'check_failed') return 'a CI check failed';
  return 'its quality gate failed';
}

/** The short version, from the facts and the Reporter's checked words. */
export function shortReport(facts: RunFacts, words: ReporterWords = factsOnlyWords(facts)): ShortReport {
  const night = facts.runWord === 'night';
  const zone = facts.timeZone;
  const span = spanText(new Date(facts.startedAt), new Date(facts.endedAt), zone, facts.zone);
  const repos = listText(facts.repos.map(shortRepo)) || 'no repo';
  const opened = facts.files.filter((file) => file.prNumber !== undefined);
  const readyFiles = opened.filter((file) => file.ready && fileCause(file) === undefined);
  const readyIssues = readyFiles.reduce((sum, file) => sum + Math.max(file.issueKeys.length - file.notFixed, 0), 0);
  const causes = facts.unknown?.problems === undefined ? facts.causes : [];
  const shown = causes.slice(0, SHORT_MAX_BULLETS);
  const wentWrong =
    facts.unknown?.problems === undefined
      ? shown.map((cause) => wentWrongItem(facts, cause))
      : [item(`Could not work out ${FACT_PART_WORDS.problems}: the details say why.`)];
  const firstHour = facts.hours[0]?.hour ?? time(facts.startedAt, zone);
  const rewrite = rewriteWords(facts);
  const before = facts.testsBefore;
  const after = facts.testsAfter;
  return {
    run: facts.run,
    night,
    hello: night ? 'Good morning' : 'Hello',
    lead: night ? 'Here is what happened while you were asleep.' : 'Here is what happened during the run.',
    when: `${span.replace(', ', ' \u00b7 ')} \u00b7 ${repos}`,
    done: doneItems(facts, readyIssues),
    wentWrong: wentWrong.length === 0 ? [item('Nothing that the records show.')] : wentWrong,
    wentWrongMore: Math.max(causes.length - shown.length, 0),
    ...(facts.needsYouItems === 0 || facts.unknown?.files !== undefined ? {} : { needsTime: `about ${facts.needsYouTime}` }),
    needs: needsItems(facts, readyFiles.length),
    hourLabels: facts.hours.map((hour) => hour.hour.slice(0, 2)),
    hours: hourRows(facts),
    hoursSpan: `${firstHour}\u2013${time(facts.endedAt, zone)}`,
    comicTitle: comicTitle(facts),
    panels: comicOf(facts, words),
    footer: {
      where: `runs/${facts.run}/morning-report.md`,
      restarts: restartsWords(facts),
      cost:
        facts.unknown?.cost === undefined
          ? `${money(facts.cost.totalUsd)}${costWords(facts.cost)?.short ?? ''}`
          : 'not worked out',
      span: `${time(facts.startedAt, zone)}\u2013${time(facts.endedAt, zone)} ${facts.zone}`,
      ...(rewrite === undefined ? {} : { rewrite }),
    },
    tiles: { fixed: readyIssues, ready: facts.readyPullRequests, gates: `${String(facts.gatesPassed)} / ${String(facts.openedPullRequests)}` },
    ...(before === undefined || after === undefined
      ? {}
      : { testsLine: `Tests: ${String(before.caught)} of ${String(before.total)} planted bugs caught before, **${String(after.caught)} of ${String(after.total)}** after${missedWords(facts, true)}.` }),
    ready: readyFiles.map((file) => linkOf(file)),
    look: opened.filter((file) => PULL_REQUEST_CAUSES.has(fileCause(file) ?? '')).map((file) => linkOf(file, lookNote(file))),
    pending: opened.filter((file) => !file.ready && fileCause(file) === undefined).map((file) => linkOf(file, 'checks not finished')),
    readyIssues,
  };
}

/** The pull requests grouped by repo, in the order they were opened. */
export function byRepo(links: readonly PullRequestLink[]): { repo: string; links: PullRequestLink[] }[] {
  const groups: { repo: string; links: PullRequestLink[] }[] = [];
  for (const link of links) {
    const group = groups.find((candidate) => candidate.repo === link.repo);
    if (group === undefined) groups.push({ repo: link.repo, links: [link] });
    else group.links.push(link);
  }
  return groups;
}

// ---- Discord -------------------------------------------------------------------------------------------------------

/** A link in Discord's content: `<…>` keeps its preview card away. */
function discordLinks(text: string, links: boolean): string {
  if (!links) return linkTexts(text);
  return text.replaceAll(/\]\((https?:\/\/[^)\s]+)\)/g, '](<$1>)');
}

function clipLine(text: string, max: number | undefined): string {
  return max === undefined || text.length <= max ? text : `${text.slice(0, max - 1)}\u2026`;
}

function squares(worked: readonly boolean[]): string {
  return worked.map((yes) => (yes ? '\ud83d\udfe9' : '\u2b1c')).join('');
}

/** The short version in Discord's own markdown: `##` and `###` headings, `-#` small lines, a blank line between sections. */
function discordLines(short: ShortReport, options: { links: boolean; clip?: number }): string[] {
  const line = (text: string): string => clipLine(discordLinks(text, options.links), options.clip);
  const bullets = (items: readonly ShortItem[]): string[] => items.map((entry) => `- ${line(entry.md)}`);
  const hours =
    short.hours.length === 0
      ? ['The hours could not be worked out.']
      : [...short.hours.map((row) => `${squares(row.worked)} ${row.tool} \u00b7 ${row.count}`), `-# One square per hour, ${short.hoursSpan}; \u2b1c = idle.`];
  const footer = [
    `-# \ud83c\udfa7 Voice note attached \u00b7 \ud83d\udcc4 Full report: ${short.footer.where} \u00b7 ${short.footer.restarts} \u00b7 cost ${short.footer.cost}`,
    ...(short.footer.rewrite === undefined ? [] : [`-# ${short.footer.rewrite}`]),
  ];
  return [
    `## \u2600\ufe0f ${short.hello}`,
    short.lead,
    `-# ${short.when}`,
    '',
    '### \u2705 Done',
    ...bullets(short.done),
    '',
    '### \u26a0\ufe0f What went wrong',
    ...bullets(short.wentWrong),
    ...(short.wentWrongMore === 0 ? [] : [`-# ${plural(short.wentWrongMore, 'more cause')} in the full report.`]),
    '',
    `### \ud83d\ude4b Needs you${short.needsTime === undefined ? '' : ` \u00b7 ${short.needsTime}`}`,
    ...bullets(short.needs.map((entry) => (entry.md.startsWith('Review and merge') ? { ...entry, md: `${entry.md} (links in the card below)` } : entry))),
    '',
    '### \ud83d\udd50 Every hour',
    ...hours,
    '',
    `### \ud83c\udf9e\ufe0f ${short.comicTitle}`,
    ...short.panels.map((panel) => line(`${panel.emoji} ${panel.tag === '' ? '' : `**${panel.tag}** `}${panel.text}`)),
    '',
    ...footer,
  ];
}

/**
 * The Discord message's text, under Discord's 2,000 characters: with its links when they fit; else without them (the
 * card under it has every link); else with long lines cut short. What went wrong is never left out.
 */
export function discordText(short: ShortReport): string {
  const tries: { links: boolean; clip?: number }[] = [{ links: true }, { links: false }, { links: false, clip: 200 }, { links: false, clip: 140 }, { links: false, clip: 100 }];
  let text = '';
  for (const options of tries) {
    text = discordLines(short, options).join('\n');
    if (text.length <= DISCORD_MAX_CHARS) return text;
  }
  return `${text.slice(0, DISCORD_MAX_CHARS - 1)}\u2026`;
}

/** The Discord message for the facts and words: the short version (also saved as morning-report-short.md). */
export function renderDiscord(facts: RunFacts, words: ReporterWords = factsOnlyWords(facts)): string {
  return discordText(shortReport(facts, words));
}

const EMBED_TITLE_NIGHT = '\ud83d\udd17 Tonight\u2019s pull requests';
const EMBED_TITLE_RUN = '\ud83d\udd17 This run\u2019s pull requests';
const GREEN = 0x23a55a;
const AMBER = 0xe3a008;

/** One field's lines, each repo on its own line(s), cut into values of at most 1,024 characters. */
function fieldValues(groups: readonly { repo: string; items: string[] }[], separator = ' '): string[] {
  const lines: string[] = [];
  for (const group of groups) {
    const head = `**${group.repo}**`;
    let current = head;
    for (const entry of group.items) {
      const join = current === head ? ' ' : separator;
      if (current !== head && `${current}${join}${entry}`.length > DISCORD_MAX_FIELD_VALUE) {
        lines.push(current);
        current = head;
      }
      current = clipLine(`${current}${current === head ? ' ' : separator}${entry}`, DISCORD_MAX_FIELD_VALUE);
    }
    lines.push(current);
  }
  const values: string[] = [];
  let value = '';
  for (const entry of lines) {
    if (value !== '' && `${value}\n${entry}`.length > DISCORD_MAX_FIELD_VALUE) {
      values.push(value);
      value = entry;
    } else value = value === '' ? entry : `${value}\n${entry}`;
  }
  if (value !== '') values.push(value);
  return values;
}

function linkMd(link: PullRequestLink): string {
  return link.url === undefined ? `#${String(link.number)}` : `[#${String(link.number)}](${link.url})`;
}

/** The pull requests by state, under the names Discord's card and the Night Board give them. */
export function pullRequestSections(short: Pick<ShortReport, 'ready' | 'look' | 'pending'>): { state: 'ready' | 'look' | 'pending'; name: string; links: readonly PullRequestLink[] }[] {
  return [
    { state: 'ready', name: '\u2705 Ready to merge', links: short.ready },
    { state: 'look', name: '\u26a0\ufe0f Needs a look', links: short.look },
    { state: 'pending', name: '\u23f3 Checks still running', links: short.pending },
  ];
}

/**
 * The card under the message: every pull request as a link, split into ✅ Ready to merge and ⚠️ Needs a look, grouped
 * by repo, within Discord's embed limits (a field's value at most 1,024 characters, 25 fields, 6,000 in all), so a
 * night with 30 pull requests still fits; past the limits the last field says how many more are in the full report.
 */
export function discordEmbeds(short: ShortReport): DiscordEmbed[] {
  const sections = pullRequestSections(short).map((section) => ({ name: section.name, links: section.links }));
  const fields: { name: string; value: string }[] = [];
  for (const section of sections) {
    const groups = byRepo(section.links).map((group) => ({ repo: group.repo, items: group.links.map((link) => (link.note === undefined ? linkMd(link) : `${linkMd(link)} ${link.note}`)) }));
    fieldValues(groups, section.links.some((link) => link.note !== undefined) ? ' \u00b7 ' : ' ').forEach((value, index) => fields.push({ name: index === 0 ? section.name : `${section.name} (more)`, value }));
  }
  if (fields.length === 0) return [];
  const title = short.night ? EMBED_TITLE_NIGHT : EMBED_TITLE_RUN;
  const size = (list: readonly { name: string; value: string }[]): number => title.length + list.reduce((sum, field) => sum + field.name.length + field.value.length, 0);
  const kept = [...fields];
  const total = (list: readonly { value: string }[]): number => list.reduce((sum, field) => sum + (field.value.match(/#\d+/g)?.length ?? 0), 0);
  const all = total(fields);
  const more = (): { name: string; value: string } => ({ name: '\u2026', value: `and ${plural(all - total(kept), 'more pull request')} in morning-report.md` });
  while (kept.length > 0 && (kept.length > DISCORD_MAX_FIELDS || size(kept) > DISCORD_MAX_EMBED_TOTAL || (kept.length < fields.length && (kept.length + 1 > DISCORD_MAX_FIELDS || size([...kept, more()]) > DISCORD_MAX_EMBED_TOTAL)))) {
    kept.pop();
  }
  const final = kept.length < fields.length ? [...kept, more()] : kept;
  return [{ title, color: short.look.length > 0 ? AMBER : GREEN, fields: final }];
}

// ---- morning-report.md's top ---------------------------------------------------------------------------------------

function escapeCell(text: string): string {
  return text.replaceAll('|', '\\|');
}

/** Where every detail is, in morning-report.md's footer: below it, which is true there. */
export const DETAILS_BELOW = '\ud83d\udcc4 Every detail is below';
/** The same, on a page that does not hold every detail (the Night Board): in morning-report.md, linked. */
export const DETAILS_IN_REPORT = '\ud83d\udcc4 Every detail: [morning-report.md](morning-report.md)';

/** The short version on top of morning-report.md: the same lines, GitHub's markdown, the panels as a 4-column table. */
export function markdownTop(short: ShortReport, title: string): string[] {
  const bullets = (items: readonly ShortItem[]): string[] => items.map((entry) => `- ${entry.md}`);
  const review = (entry: ShortItem): ShortItem => {
    if (/^(Fix|Re-run|Add the test)/.test(entry.md)) {
      // Each pull request to look at, linked; numbers repeat across repos, so the repo before it picks the right one.
      // A repo name starts where a word starts and is at most 100 characters, so no word is scanned twice (S8786).
      const md = entry.md.replaceAll(/(?:(?<![\w.-])([\w.-]{1,100}) )?#(\d{1,6})/g, (match, repo: string | undefined, number: string) => {
        const link = short.look.find((candidate) => candidate.number === Number(number) && (repo === undefined || candidate.repo === repo));
        return link === undefined ? match : `${repo === undefined ? '' : `${repo} `}${linkMd(link)}`;
      });
      return { ...entry, md };
    }
    if (!entry.md.startsWith('Review and merge') || short.ready.length === 0) return entry;
    const links = byRepo(short.ready).map((group) => `${group.repo} ${group.links.map(linkMd).join(' ')}`);
    return { ...entry, md: `${entry.md}: ${links.join(' \u00b7 ')}` };
  };
  const hours =
    short.hours.length === 0
      ? ['The hours could not be worked out.']
      : [...short.hours.map((row) => `${squares(row.worked)} ${row.tool} \u00b7 ${row.count}<br>`), `<sub>One square per hour, ${short.hoursSpan}; \u2b1c means the tool sat idle that hour.</sub>`];
  const footer = `\ud83c\udfa7 The voice note: [morning-report.m4a](morning-report.m4a) \u00b7 ${DETAILS_BELOW}, and the run's own lines in [night.log](night.log) \u00b7 ${short.footer.restarts} \u00b7 cost ${short.footer.cost}`;
  return [
    `# \u2600\ufe0f ${title}`,
    '',
    `**${short.hello}. ${short.lead}**`,
    '',
    `<sub>${short.when} \u00b7 [night.log](night.log)</sub>`,
    '',
    '## \u2705 Done',
    '',
    ...bullets(short.done),
    '',
    '## \u26a0\ufe0f What went wrong',
    '',
    ...bullets(short.wentWrong),
    ...(short.wentWrongMore === 0 ? [] : ['', `<sub>${plural(short.wentWrongMore, 'more cause')} in the details below.</sub>`]),
    '',
    `## \ud83d\ude4b Needs you${short.needsTime === undefined ? '' : ` \u00b7 ${short.needsTime}`}`,
    '',
    ...bullets(short.needs.map(review)),
    '',
    '## \ud83d\udd50 Every hour',
    '',
    ...hours,
    '',
    `## \ud83c\udf9e\ufe0f ${short.comicTitle}`,
    '',
    `| ${short.panels.map((panel) => `${panel.emoji} ${panel.label}`).join(' | ')} |`,
    `| ${short.panels.map(() => '---').join(' | ')} |`,
    `| ${short.panels.map((panel) => escapeCell(`${panel.tag === '' ? '' : `**${panel.tag}** `}${panel.text}`)).join(' | ')} |`,
    '',
    `<sub>${footer}</sub>`,
    ...(short.footer.rewrite === undefined ? [] : ['', `<sub>${short.footer.rewrite}</sub>`]),
  ];
}

// ---- the voice note ------------------------------------------------------------------------------------------------

/** How the Reporter opens the voice note on a night; a daytime run opens with "Hello" (only a night says good morning). */
export const VOICE_OPENING = "Good morning, this is the Graveyard Shift's Reporter.";
/** About 44 seconds at 170 words a minute; the recording itself checks it runs at most 45. */
export const VOICE_MAX_WORDS = 125;

/** What each line of the voice note is about. */
export type VoiceTopic = 'opening' | 'done' | 'wrong' | 'needs' | 'signoff';

/** One line of the voice note, which the Reporter reads in one voice. */
export interface VoiceLine {
  readonly topic: VoiceTopic;
  readonly text: string;
  /** Never left out: the opening, what was done first, what went wrong first, what needs you. */
  readonly keep: boolean;
  /** Of the other lines, the one with the highest rank is left out first. */
  readonly drop: number;
  /** For a line that is never left out: what it says, with no number, if its numbers fail the check. */
  readonly plain?: string;
}

/**
 * The voice note's script: the short version's own lines, in its order: what was done, what went wrong, what needs
 * you. The opening, the first line of each and what needs you are never left out; past VOICE_MAX_WORDS the sign-off
 * goes first, then the later lines of what was done, then those of what went wrong.
 */
export function voiceLines(short: ShortReport): VoiceLine[] {
  const lines: VoiceLine[] = [{ topic: 'opening', text: short.night ? VOICE_OPENING : "Hello, this is the Graveyard Shift's Reporter.", keep: true, drop: 0 }];
  short.done.forEach((entry, index) => {
    const text = index === 0 ? `Done: ${lower(entry.say)}` : entry.say;
    // The good news past the first line goes before what went wrong: an honest note keeps the bad news.
    lines.push({ topic: 'done', text: ending(text), keep: index === 0, drop: index === 0 ? 0 : 8 - index, ...(index === 0 ? { plain: 'What was done is in the written report.' } : {}) });
  });
  short.wentWrong.forEach((entry, index) => {
    const text = index === 0 ? `What went wrong: ${lower(entry.say)}` : entry.say;
    lines.push({ topic: 'wrong', text: ending(text), keep: index === 0, drop: index === 0 ? 0 : 4 - index, ...(index === 0 ? { plain: 'What went wrong is in the written report.' } : {}) });
  });
  const needs = short.needs.map((entry) => lower(entry.say).replace(/\.$/, ''));
  const when = short.needsTime === undefined ? '' : `, ${spoken(short.needsTime)}`;
  lines.push({ topic: 'needs', text: ending(`Needs you${when}: ${needs.join('; ')}`), keep: true, drop: 0, plain: 'What needs you is in the written report.' });
  lines.push({ topic: 'signoff', text: `The written report has every detail. Have a good ${short.night ? 'morning' : 'day'}.`, keep: false, drop: 9 });
  const words = (kept: readonly VoiceLine[]): number => kept.reduce((sum, line) => sum + line.text.split(' ').length, 0);
  let voice = lines;
  while (words(voice) > VOICE_MAX_WORDS) {
    const droppable = voice.filter((line) => !line.keep);
    const next = droppable.sort((a, b) => b.drop - a.drop)[0];
    if (next === undefined) break;
    voice = voice.filter((line) => line !== next);
  }
  return voice;
}

function lower(text: string): string {
  // Keep a capital that starts a name (SonarQube, Tirion) or a number word; lower only a plain first word.
  return /^[A-Z][a-z]+\b/.test(text) && !/^(SonarQube|Tirion|Stryker|Omega|GitHub)\b/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

function ending(text: string): string {
  const plain = text.trim();
  return /[.!?]$/.test(plain) ? plain : `${plain}.`;
}

/** The voice note's script as one text, in order. */
export function voiceScript(short: ShortReport): string {
  return voiceLines(short)
    .map((line) => line.text)
    .join(' ');
}
