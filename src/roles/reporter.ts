// The Reporter (docs/design.md, "The crew"; docs/morning-report.md): an Omega agent on its own model (models.reporter)
// that writes the words around the morning report's facts, in the crew's voice. It never computes anything: every
// number comes from src/report/facts.ts, and a checker rejects its words when they hold a number (or a commit SHA)
// that is not in the facts. Then, or when the model cannot be used (no key, the budget spent, an error), the report
// keeps its plain facts-only wording. An answer that cannot be read (cut off at its output limit, or with no headline)
// is asked for once more first; a call that fails because the network is down waits for it and is asked again.
import { type ModelProvider, type RunOutput, runAgent } from '@future-agi/omega-core';
import type { Secrets } from '../env.ts';
import { type ModelWayOptions, type NightBudget, agentModel, wayOf } from '../state/budget.ts';
import { NO_TRACING, type Tracing } from '../tracing.ts';
import { type RunFacts, fileCause } from '../report/facts.ts';
import { COMIC_PANELS, type ComicPanels, type ReporterWords, factsOnlyWords } from '../report/render.ts';
import { contentText } from './scout.ts';
import { type NetworkWait, networkError } from '../workflow/network.ts';

/**
 * The room the Reporter's answer has, in output tokens, thinking included. Its JSON (headline, what went wrong,
 * suggestions, sign-off and the comic strip) took 1,264 and 1,301 of the 1,500 it had, and was sometimes cut off
 * there; a night's budget reserve would have given it only Omega's default of 1,024.
 */
export const REPORTER_MAX_OUTPUT_TOKENS = 8_192;
/** How many times the Reporter is asked when its answer cannot be read: once more after the first. */
export const REPORTER_TRIES = 2;

export const REPORTER_INSTRUCTIONS = [
  'You are the Reporter of Graveyard Shift, a crew of agents that fixes SonarQube issues overnight, but only where planted',
  'bugs (mutants) prove the tests would catch a mistake. You write the words of the morning report around facts that the',
  'code computed. Write in the crew\'s voice ("I"): clear, honest, a little fun, never fake. Short and honest beats',
  'impressive: if the run went badly, the headline says so, and what went wrong comes before the good news.',
  'Rules: use only the facts you are given; every number you write must appear in them exactly as given (do not round,',
  'add up or convert anything); write no number that is not there; invent no event, file, person or reason. Give a',
  'reason only as the facts give it, for that same event: one reason covers several events only when the facts give each',
  'of them that reason (each hand-back has its own reason in its file\'s handbacks[].backs; two hand-backs for different',
  'reasons are told with each reason, never as one). A mutant a',
  'person approved is "approved by a person", never "harmless", and never call a mutant the tests miss unimportant or',
  'say which bugs "matter": a person approved it, that is all. A file whose mutants wait in the approval inbox is',
  '"waiting for you", never "gave up". When the facts list nothing that went wrong, give no "wentWrong".',
  'The reader is a busy senior engineer with 60 seconds: plain words, no SonarQube issue keys, no Stryker mutator names',
  '(say "planted bugs"), no check counts (say "the Prover\'s checks all passed"). Call the run what the facts\' runWord',
  'says: a daytime run is a "run", never a "night", and only a night opens with "Good morning".',
  'Also draw the comic strip, "The night in 4 panels": one line each for the start, the hardest moment, the best fix and',
  'the handover, each told from the facts (the report\'s facts-only panels show which ones). Be light and friendly, the',
  'funniest true line wins; but no jokes about people, and what went wrong is still said plainly in its panel. Start no',
  'panel with an emoji, its name or its time: the report adds them. The best fix is always the facts\' bestFix: with',
  'confirmed, a fix SonarQube confirmed after the merge (never call it ready); without, a pull request that is ready to',
  'merge; name no other pull request in it (none at all when bestFix is absent). Start the best fix with its file\'s name',
  '("node.ts lost a loop …") and do not name its pull request: the report shows it before the panel. Keep each panel',
  'under 200 characters: a longer one is not used. Say the time',
  'a person needs as the facts\' needsYouTime says it ("about 2 h 30 min"), never as a count of minutes. Part-way means',
  'started: when time ran out, say it as the facts\' clock cause does ("1 file part-way and 9 not started"), never count',
  'a file that never started as part-way. When time ran out, the headline says so in those words.',
  'Name every pull request with its repo before its number ("actual #16", never "#16" alone): numbers repeat across repos.',
  '"Fixed" is SonarQube\'s word, not ours: an issue is fixed only when the facts\' confirmed says SonarQube closed it as',
  'FIXED after the merge (confirmed.fixed). Without confirmed, never write "fixed": a pull request is ready to merge, for',
  'its SonarQube issues, and SonarQube confirms a fix after the merge.',
  'Answer with JSON only, no code fence:',
  '{"headline": "one sentence that leads with the SonarQube issues SonarQube confirmed fixed (or, without confirmed, the pull requests ready to merge and the issues they are for) and what needs a person (how many things, about how many minutes); never lead with the number of planted bugs",',
  '"wentWrong": "one sentence before the list of what went wrong",',
  '"suggestions": ["at most 3 repair suggestions, from the facts"],',
  '"signoff": "one short closing line",',
  '"comic": {"start": "one line", "hardest": "one line", "bestFix": "one line", "handover": "one line"}}.',
].join(' ');

/** A number as the checker compares it: `1,234` is `1234`, `0.480` is `0.48`; times like `07:03` stay as written. */
function normal(token: string): string {
  const plain = token.replaceAll(',', '');
  if (plain.includes(':')) return plain;
  const value = Number(plain);
  return Number.isFinite(value) ? String(value) : plain;
}

const URL = /https?:\/\/\S+/g;
const NUMBER = /\d+(?:,\d{3})*(?:[.:]\d+)*/g;
/** A commit SHA (or its short form): hex with at least one letter and one digit. */
const SHA = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g;

/** The numbers in a text, normalised; URLs and commit SHAs are not numbers. */
export function numbersIn(text: string): string[] {
  const plain = text.replaceAll(URL, ' ').replaceAll(SHA, ' ');
  return [...plain.matchAll(NUMBER)].map((match) => normal(match[0]));
}

function shasIn(text: string): string[] {
  return [...text.replaceAll(URL, ' ').matchAll(SHA)].map((match) => match[0]);
}

/** What the facts allow: every number and SHA in the facts and in the report's facts-only text. */
export interface AllowedFacts {
  readonly numbers: ReadonlySet<string>;
  readonly shas: readonly string[];
}

export function allowedFacts(facts: RunFacts, factsText: string): AllowedFacts {
  const all = `${JSON.stringify(facts)}\n${factsText}`;
  return { numbers: new Set(numbersIn(all)), shas: shasIn(all) };
}

function wordTexts(words: ReporterWords): string[] {
  const comic = words.comic === undefined ? [] : COMIC_PANELS.map((panel) => words.comic?.[panel.key]);
  return [words.headline, words.wentWrong, words.signoff, ...(words.suggestions ?? []), ...comic].filter((text): text is string => text !== undefined);
}

// Its count starts where a number starts and is at most 4 digits, so no position is scanned twice (SonarQube S8786).
// "stopped 2 files part-way" is matched from its "2".
const PART_WAY = /(?<!\d)(\d{1,4}) files? (?:(?:were|was|left|stopped) )?part-way/gi;

/**
 * The counts of files the Reporter's words call part-way that are not how many the clock stopped after they started
 * (Run 3's "10 files part-way", when 1 had started and 9 never did); empty when the words may be sent.
 */
export function wrongPartWay(words: ReporterWords, facts: Pick<RunFacts, 'files'>): string[] {
  const started = facts.files.filter((file) => fileCause(file) === 'clock' && file.started).length;
  const wrong = new Set<string>();
  for (const text of wordTexts(words)) {
    for (const match of text.matchAll(PART_WAY)) {
      const count = match[1] ?? '';
      if (Number(count) !== started) wrong.add(`${count} part-way (${String(started)} started)`);
    }
  }
  return [...wrong];
}

/**
 * The Reporter's sentences that call something fixed when SonarQube has not confirmed it after the merge (the facts have
 * no `confirmed`); empty when the words may be sent. "Fixed" is SonarQube's word.
 */
export function unconfirmedFixed(words: ReporterWords, facts: Pick<RunFacts, 'confirmed'>): string[] {
  if (facts.confirmed !== undefined) return [];
  return wordTexts(words).filter((text) => /\bfixed\b/i.test(text));
}

/**
 * The pull request numbers the Reporter's words say without their repo, in a run on several repos (`#16`, when hono #16
 * and actual #16 are two); empty when the words may be sent.
 */
export function barePullRequests(words: ReporterWords, facts: Pick<RunFacts, 'repos'>): string[] {
  if (facts.repos.length < 2) return [];
  const names = facts.repos.map((repo) => (repo.split('/').at(-1) ?? repo).toLowerCase());
  const bare = new Set<string>();
  for (const text of wordTexts(words)) {
    for (const match of text.matchAll(/(?:([\w.-]{1,100}) )?#(\d{1,6})\b/g)) {
      if (!names.includes((match[1] ?? '').toLowerCase())) bare.add(`#${match[2] ?? ''}`);
    }
  }
  return [...bare];
}

/** The numbers and SHAs in the Reporter's words that are not in the facts; empty when the words may be sent. */
export function unknownNumbers(words: ReporterWords, allowed: AllowedFacts): string[] {
  const unknown = new Set<string>();
  for (const text of wordTexts(words)) {
    for (const number of numbersIn(text)) if (!allowed.numbers.has(number)) unknown.add(number);
    for (const sha of shasIn(text)) if (!allowed.shas.some((known) => known.startsWith(sha) || sha.startsWith(known))) unknown.add(sha);
  }
  return [...unknown];
}

const MAX_LINE_CHARS = 400;
/** A comic panel is one short line. */
const MAX_PANEL_CHARS = 200;

/** The four panels, each one line; undefined unless all four are there. */
function comicOf(value: unknown): ComicPanels | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const panels: Partial<Record<keyof ComicPanels, string>> = {};
  for (const { key } of COMIC_PANELS) {
    const text = line(record[key]);
    if (text === undefined) return undefined;
    panels[key] = text.length > MAX_PANEL_CHARS ? `${text.slice(0, MAX_PANEL_CHARS - 1)}\u2026` : text;
  }
  return panels as ComicPanels;
}

function line(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replaceAll(/\s+/g, ' ').trim();
  if (text === '') return undefined;
  return text.length > MAX_LINE_CHARS ? `${text.slice(0, MAX_LINE_CHARS - 1)}\u2026` : text;
}

/** Reads the agent's JSON answer; undefined when it has no headline. */
export function parseWords(text: string): ReporterWords | undefined {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let parsed: unknown;
  try {
    parsed = start < 0 || end <= start ? undefined : JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  const headline = line(record.headline);
  if (headline === undefined) return undefined;
  const suggestions = Array.isArray(record.suggestions) ? record.suggestions.map(line).filter((item): item is string => item !== undefined).slice(0, 3) : undefined;
  const optional = (key: string): Record<string, string> => {
    const value = line(record[key]);
    return value === undefined ? {} : { [key]: value };
  };
  const comic = comicOf(record.comic);
  return {
    headline,
    ...(comic === undefined ? {} : { comic }),
    ...optional('wentWrong'),
    ...optional('signoff'),
    ...(suggestions === undefined || suggestions.length === 0 ? {} : { suggestions }),
  };
}

export interface ReporterOptions extends ModelWayOptions {
  /** models.reporter. */
  readonly model: string;
  readonly secrets: Secrets;
  readonly budget?: NightBudget;
  readonly tracing?: Tracing;
  /** Tests pass a scripted model. */
  readonly provider?: ModelProvider;
  /** Waits for the network when a call fails because it is down; then the Reporter is asked again. */
  readonly network?: NetworkWait;
}

export interface ReporterResult {
  readonly words: ReporterWords;
  /** `agent`: the Reporter's words passed the check; `facts`: the plain facts-only wording. */
  readonly by: 'agent' | 'facts';
  /** Why the facts-only wording was used. */
  readonly why?: string;
  /** The provider's stop reason, when the last answer was cut off at its output limit (`max_tokens`). */
  readonly stopReason?: string;
  /** How many times the agent was asked. */
  readonly tries?: number;
}

/** One ask: the answer's text and, when it was cut off, the provider's stop reason. */
interface Ask {
  readonly text: string;
  readonly stopReason?: string;
}

/** The provider's stop reason when the answer was cut off at its output limit, else undefined. */
export function cutOffReason(result: Pick<RunOutput, 'truncation' | 'outputTruncation'>): string | undefined {
  if (result.truncation?.kind === 'max_tokens') return result.truncation.providerReason;
  return result.outputTruncation?.reason === 'output_limit' ? result.outputTruncation.providerStopReason : result.outputTruncation?.providerStopReason;
}

/** The first line of an error, in its own words. */
function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n')[0] ?? message;
}

/** Asks the agent once; a call that fails because the network is down waits for it and asks again. */
async function ask(facts: RunFacts, factsText: string, options: ReporterOptions): Promise<Ask> {
  for (;;) {
    try {
      const base =
        options.provider ??
        agentModel({ secrets: options.secrets, model: options.model, agent: 'reporter', maxTokens: REPORTER_MAX_OUTPUT_TOKENS, ...wayOf(options) });
      const provider = options.budget === undefined ? base : options.budget.budgeted(base, 'reporter', { reserveOutputTokens: REPORTER_MAX_OUTPUT_TOKENS });
      const result = await runAgent(
        { id: 'reporter', name: 'Reporter', instructions: REPORTER_INSTRUCTIONS, model: provider.id },
        `The facts of run ${facts.run}, as JSON:\n${JSON.stringify(facts)}\n\nThe report in its plain facts-only wording:\n${factsText}\n\nWrite the words, as JSON.`,
        { providers: [provider], ...(options.tracing ?? NO_TRACING).options, run: { userId: 'night', workspaceId: 'graveyard-shift' } },
      );
      const stopReason = cutOffReason(result);
      return { text: contentText(result.content), ...(stopReason === undefined ? {} : { stopReason }) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const network = networkError(message);
      if (network !== undefined && options.network !== undefined && (await options.network.waitForNetwork('the Reporter agent', network))) continue;
      // Cut off with nothing to show ("no user-visible content … max_tokens"): an answer that could not be read.
      if (/max_tokens/.test(message)) return { text: '', stopReason: 'max_tokens' };
      throw error;
    }
  }
}

/** Why an answer could not be read, in a few words. */
function unreadable(answer: Ask): string {
  return answer.stopReason === undefined ? 'it gave no headline' : `it was cut off at its output limit (stop reason: ${answer.stopReason})`;
}

/**
 * The Reporter agent's words for the report, checked: words with a number (or SHA) not in the facts are rejected, and
 * the facts-only wording is used instead. An answer that cannot be read is asked for once more first.
 */
export async function reporterWords(facts: RunFacts, factsText: string, options: ReporterOptions): Promise<ReporterResult> {
  const plain = factsOnlyWords(facts);
  const budgetCheck = options.budget?.check();
  if (budgetCheck !== undefined && !budgetCheck.ok) return { words: plain, by: 'facts', why: budgetCheck.message };
  const reasons: string[] = [];
  let last: Ask | undefined;
  for (let tries = 1; tries <= REPORTER_TRIES; tries += 1) {
    try {
      last = await ask(facts, factsText, options);
    } catch (error) {
      const earlier = reasons.length === 0 ? '' : ` (after an answer that could not be read: ${reasons.join('; ')})`;
      return { words: plain, by: 'facts', why: `the Reporter agent could not run: ${firstLine(error)}${earlier}`, tries };
    }
    const words = last.stopReason === undefined ? parseWords(last.text) : undefined;
    if (words === undefined) {
      reasons.push(unreadable(last));
      continue;
    }
    const unknown = unknownNumbers(words, allowedFacts(facts, factsText));
    if (unknown.length > 0) return { words: plain, by: 'facts', why: `the Reporter's words hold numbers that are not in the facts: ${unknown.join(', ')}`, tries };
    const partWay = wrongPartWay(words, facts);
    if (partWay.length > 0) return { words: plain, by: 'facts', why: `the Reporter's words count files part-way that never started: ${partWay.join(', ')}`, tries };
    const bare = barePullRequests(words, facts);
    if (bare.length > 0) return { words: plain, by: 'facts', why: `the Reporter's words name a pull request without its repo: ${bare.join(', ')}`, tries };
    const fixed = unconfirmedFixed(words, facts);
    if (fixed.length > 0) return { words: plain, by: 'facts', why: `the Reporter's words call something fixed that SonarQube has not confirmed after the merge: \u201c${fixed[0] ?? ''}\u201d`, tries };
    return { words: { ...words, suggestions: words.suggestions ?? plain.suggestions ?? [] }, by: 'agent', tries };
  }
  const stop = last?.stopReason;
  return {
    words: plain,
    by: 'facts',
    why: `the Reporter agent's answer could not be read ${String(REPORTER_TRIES)} times: ${reasons.join('; ')}`,
    tries: REPORTER_TRIES,
    ...(stop === undefined ? {} : { stopReason: stop }),
  };
}
