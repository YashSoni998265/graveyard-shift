// The Reporter (docs/design.md, "The crew"; docs/morning-report.md): an Omega agent on its own model (models.reporter)
// that writes the words around the morning report's facts, in the crew's voice. It never computes anything: every
// number comes from src/report/facts.ts, and a checker rejects its words when they hold a number (or a commit SHA)
// that is not in the facts. Then, or when the model cannot be used (no key, the budget spent, an error), the report
// keeps its plain facts-only wording.
import { type ModelProvider, runAgent } from '@future-agi/omega-core';
import type { Secrets } from '../env.ts';
import { type NightBudget, anthropicModel } from '../state/budget.ts';
import { NO_TRACING, type Tracing } from '../tracing.ts';
import type { RunFacts } from '../report/facts.ts';
import { COMIC_PANELS, type ComicPanels, type ReporterWords, factsOnlyWords } from '../report/render.ts';
import { contentText } from './scout.ts';

export const REPORTER_INSTRUCTIONS = [
  'You are the Reporter of Graveyard Shift, a crew of agents that fixes SonarQube issues overnight, but only where planted',
  'bugs (mutants) prove the tests would catch a mistake. You write the words of the morning report around facts that the',
  'code computed. Write in the crew\'s voice ("I"): clear, honest, a little fun, never fake. Short and honest beats',
  'impressive: if the run went badly, the headline says so, and what went wrong comes before the good news.',
  'Rules: use only the facts you are given; every number you write must appear in them exactly as given (do not round,',
  'add up or convert anything); write no number that is not there; invent no event, file, person or reason. A mutant a',
  'person approved is "approved by a person", never "harmless", and never call a mutant the tests miss unimportant or',
  'say which bugs "matter": a person approved it, that is all. A file whose mutants wait in the approval inbox is',
  '"waiting for you", never "gave up". When the facts list nothing that went wrong, give no "wentWrong".',
  'The reader is a busy senior engineer with 60 seconds: plain words, no SonarQube issue keys, no Stryker mutator names',
  '(say "planted bugs"), no check counts (say "the Prover\'s checks all passed"). Call the run what the facts\' runWord',
  'says: a daytime run is a "run", never a "night", and only a night opens with "Good morning".',
  'Also draw the comic strip, "The night in 4 panels": one line each for the start, the hardest moment, the best fix and',
  'the handover, each told from the facts (the report\'s facts-only panels show which ones). Be light and friendly, the',
  'funniest true line wins; but no jokes about people, and what went wrong is still said plainly in its panel. Start no',
  'panel with an emoji or its name: the report adds both.',
  'Answer with JSON only, no code fence:',
  '{"headline": "one sentence that leads with what was fixed (SonarQube issues, pull requests) and what needs a person (how many things, about how many minutes); never lead with the number of planted bugs",',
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

export interface ReporterOptions {
  /** models.reporter. */
  readonly model: string;
  readonly secrets: Secrets;
  readonly budget?: NightBudget;
  readonly tracing?: Tracing;
  /** Tests pass a scripted model. */
  readonly provider?: ModelProvider;
  readonly fetch?: typeof fetch;
}

export interface ReporterResult {
  readonly words: ReporterWords;
  /** `agent`: the Reporter's words passed the check; `facts`: the plain facts-only wording. */
  readonly by: 'agent' | 'facts';
  /** Why the facts-only wording was used. */
  readonly why?: string;
}

/**
 * The Reporter agent's words for the report, checked: words with a number (or SHA) not in the facts are rejected, and
 * the facts-only wording is used instead.
 */
export async function reporterWords(facts: RunFacts, factsText: string, options: ReporterOptions): Promise<ReporterResult> {
  const plain = factsOnlyWords(facts);
  const budgetCheck = options.budget?.check();
  if (budgetCheck !== undefined && !budgetCheck.ok) return { words: plain, by: 'facts', why: budgetCheck.message };
  let answer: string;
  try {
    const base =
      options.provider ??
      anthropicModel({ secrets: options.secrets, model: options.model, agent: 'reporter', maxTokens: 1_500, ...(options.fetch === undefined ? {} : { fetch: options.fetch }) });
    const provider = options.budget === undefined ? base : options.budget.budgeted(base, 'reporter');
    const result = await runAgent(
      { id: 'reporter', name: 'Reporter', instructions: REPORTER_INSTRUCTIONS, model: provider.id },
      `The facts of run ${facts.run}, as JSON:\n${JSON.stringify(facts)}\n\nThe report in its plain facts-only wording:\n${factsText}\n\nWrite the words, as JSON.`,
      { providers: [provider], ...(options.tracing ?? NO_TRACING).options, run: { userId: 'night', workspaceId: 'graveyard-shift' } },
    );
    answer = contentText(result.content);
  } catch (error) {
    return { words: plain, by: 'facts', why: `the Reporter agent could not run: ${error instanceof Error ? (error.message.split('\n')[0] ?? error.message) : String(error)}` };
  }
  const words = parseWords(answer);
  if (words === undefined) return { words: plain, by: 'facts', why: 'the Reporter agent gave no headline' };
  const unknown = unknownNumbers(words, allowedFacts(facts, factsText));
  if (unknown.length > 0) return { words: plain, by: 'facts', why: `the Reporter's words hold numbers that are not in the facts: ${unknown.join(', ')}` };
  return { words: { ...words, suggestions: words.suggestions ?? plain.suggestions ?? [] }, by: 'agent' };
}
