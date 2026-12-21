// Writes a run's morning report (docs/morning-report.md): the facts from the run's records, the Reporter agent's words
// (checked number by number), runs/<run>/morning-report.md, and beside it the short version (morning-report-short.md)
// and the voice note (morning-report.m4a), saved every time so both can be shown; the short version goes to Discord
// with the voice note when the webhook is set. The night's report step calls it after the end; `npm run report` calls
// it for any finished run.
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Secrets } from '../env.ts';
import { type ReporterResult, reporterWords } from '../roles/reporter.ts';
import type { ApprovalInbox, MutantDecision } from '../state/approvals.ts';
import type { NightBudget } from '../state/budget.ts';
import { type DiscordResult, postToDiscord } from '../tools/discord.ts';
import { VOICE_FILE, type VoiceResult, makeVoiceNote } from '../tools/voice.ts';
import type { Tracing } from '../tracing.ts';
import { FACT_PART_WORDS, type FactPart, type RunFacts, approvalKeys, computeFacts, whyOf } from './facts.ts';
import { factsOnlyWords, renderDiscord, renderReport, voiceScript } from './render.ts';

export const REPORT_FILE = 'morning-report.md';
/** The short version, as Discord gets it. */
export const SHORT_REPORT_FILE = 'morning-report-short.md';

export interface MorningReportOptions {
  readonly runDir: string;
  readonly secrets: Secrets;
  /** models.reporter. */
  readonly model: string;
  /** report.discord_webhook_env: the .env name of the webhook. */
  readonly webhookEnv: string;
  /** The approval inbox, for where each mutant's request stands now. */
  readonly inbox?: ApprovalInbox;
  readonly budget?: NightBudget;
  readonly tracing?: Tracing;
  /** False: no model call, the facts-only wording. */
  readonly useModel?: boolean;
  /** False: write the report only, never post. */
  readonly post?: boolean;
  /** Tests replace the agent, Discord and the voice note. */
  readonly words?: (facts: RunFacts, factsText: string) => Promise<ReporterResult>;
  readonly postToDiscord?: typeof postToDiscord;
  readonly makeVoiceNote?: typeof makeVoiceNote;
}

export interface MorningReportResult {
  readonly path: string;
  /** Where the short version is saved. */
  readonly shortPath: string;
  readonly facts: RunFacts;
  readonly markdown: string;
  readonly discord: string;
  readonly wordsBy: 'agent' | 'facts';
  readonly wordsWhy?: string;
  /** Undefined when nothing was posted (no webhook, or posting is off). */
  readonly posted?: DiscordResult;
  /** The voice note, made every time (or why not, on a machine without macOS say). */
  readonly voice: VoiceResult;
  /** Why the approval inbox was not read, when it could not be. */
  readonly inboxWhy?: string;
  /** Why nothing was posted, when nothing was. */
  readonly notPosted?: string;
}

/** No local home-folder path in any format (docs/morning-report.md, "Nothing private"). */
export function withoutHome(text: string, home = homedir()): string {
  return home === '' || home === '/' ? text : text.replaceAll(home, '~');
}

async function decisionsOf(runDir: string, inbox: ApprovalInbox | undefined): Promise<{ decisions?: Map<string, MutantDecision>; why?: string }> {
  if (inbox === undefined) return {};
  try {
    return { decisions: await inbox.decisions(approvalKeys(runDir)) };
  } catch (error) {
    return { why: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The report when even the facts or the writing failed: it says so, why, and where the run's own lines are, so the run
 * folder always has a morning-report.md.
 */
export function bareReport(run: string, why: string): string {
  return [
    `# Morning report: ${run}`,
    '',
    `> The morning report failed: ${why}`,
    '',
    'Nothing else in it could be worked out. [night.log](night.log) has what the run did, line by line; `npm run report` writes the report again once the cause is fixed.',
    '',
  ].join('\n');
}

/**
 * Writes the report, its short version and the voice note. A part of the facts or a section that cannot be worked out
 * says so in one line and the rest is still written; when even that fails, a bare morning-report.md says the report
 * failed and why, and the error is thrown on.
 */
export async function writeMorningReport(options: MorningReportOptions): Promise<MorningReportResult> {
  const path = join(options.runDir, REPORT_FILE);
  // Set once the full report is on disk: a later failure must not replace it with the bare one.
  const progress = { written: false };
  try {
    return await writeAll(options, () => {
      progress.written = true;
    });
  } catch (error) {
    if (progress.written) throw error;
    const why = whyOf(error);
    try {
      writeFileSync(path, withoutHome(bareReport(basename(options.runDir), why)));
    } catch (bareError) {
      throw new Error(`${why}; and the bare ${REPORT_FILE} could not be written either: ${whyOf(bareError)}`, { cause: bareError });
    }
    throw new Error(`${why} (a bare ${REPORT_FILE} says so)`, { cause: error });
  }
}

async function wordsOf(options: MorningReportOptions, facts: RunFacts, factsText: string): Promise<ReporterResult> {
  if (options.useModel === false) return { words: factsOnlyWords(facts), by: 'facts', why: 'the Reporter agent was not asked (--no-model)' };
  try {
    return await (options.words ?? ((f, text) => reporterWords(f, text, { model: options.model, secrets: options.secrets, ...budgetAndTracing(options) })))(facts, factsText);
  } catch (error) {
    return { words: factsOnlyWords(facts), by: 'facts', why: `the Reporter agent could not run: ${whyOf(error)}` };
  }
}

/** One short format, or a line saying it could not be written and why. */
function orSaid(what: string, render: () => string): string {
  try {
    return render();
  } catch (error) {
    return `The ${what} could not be written: ${whyOf(error)}. The full report is in ${REPORT_FILE}.`;
  }
}

async function writeAll(options: MorningReportOptions, onWritten: () => void): Promise<MorningReportResult> {
  const { decisions, why: inboxWhy } = await decisionsOf(options.runDir, options.inbox);
  const facts = computeFacts(options.runDir, decisions === undefined ? {} : { decisions });
  const factsText = renderReport(facts);
  const chosen = await wordsOf(options, facts, factsText);
  const markdown = withoutHome(renderReport(facts, chosen.words));
  const path = join(options.runDir, REPORT_FILE);
  writeFileSync(path, markdown);
  onWritten();
  const discord = withoutHome(orSaid('short version', () => renderDiscord(facts, chosen.words)));
  const shortPath = join(options.runDir, SHORT_REPORT_FILE);
  writeFileSync(shortPath, `${discord}\n`);
  // The voice note is made every time, posted or not, so the run folder always holds all three formats.
  const script = orSaid('voice note', () => voiceScript(facts, chosen.words));
  let voice: VoiceResult;
  try {
    voice = await (options.makeVoiceNote ?? makeVoiceNote)({ script, dir: options.runDir });
  } catch (error) {
    voice = { made: false, why: whyOf(error) };
  }
  const base: MorningReportResult = {
    path,
    shortPath,
    facts,
    markdown,
    discord,
    voice,
    wordsBy: chosen.by,
    ...(chosen.why === undefined ? {} : { wordsWhy: chosen.why }),
    ...(inboxWhy === undefined ? {} : { inboxWhy }),
  };
  const webhook = options.secrets.get(options.webhookEnv);
  // No webhook: the three formats are saved and nothing is posted, quietly.
  if (options.post === false) return { ...base, notPosted: 'posting is off (--no-post)' };
  if (webhook === undefined) return { ...base, notPosted: `${options.webhookEnv} is not set` };
  const posted = await (options.postToDiscord ?? postToDiscord)({ webhookUrl: webhook, content: discord, ...(voice.made ? { attachmentPath: voice.path } : {}) });
  return { ...base, posted };
}

function budgetAndTracing(options: MorningReportOptions): { budget?: NightBudget; tracing?: Tracing } {
  return { ...(options.budget === undefined ? {} : { budget: options.budget }), ...(options.tracing === undefined ? {} : { tracing: options.tracing }) };
}

/** One line for night.log and the command line: where the report is, whose words, and whether it was posted. */
export function describeReport(result: MorningReportResult, webhookEnv: string): string {
  const words = result.wordsBy === 'agent' ? 'words by the Reporter agent, every number checked against the facts' : `facts-only wording (${result.wordsWhy ?? 'no reason'})`;
  let posted = `not posted: ${result.notPosted ?? `${webhookEnv} is not set`}`;
  if (result.posted !== undefined) {
    const voice = result.voice.made ? 'with the voice note' : 'without a voice note';
    posted = result.posted.ok ? `posted to Discord ${voice}` : `Discord post failed: ${result.posted.error ?? 'unknown error'}`;
  }
  const saved = result.voice.made ? `saved ${SHORT_REPORT_FILE} and ${VOICE_FILE} beside it` : `saved ${SHORT_REPORT_FILE} beside it; no voice note (${result.voice.why})`;
  const unknown = Object.entries(result.facts.unknown ?? {}).map(([part, why]) => `${FACT_PART_WORDS[part as FactPart]} (${why})`);
  const gaps = unknown.length === 0 ? '' : `; could not work out ${unknown.join(', ')}, and the report says so where they go`;
  return `morning report written: ${withoutHome(result.path)} (${words}); ${posted}; ${saved}${gaps}`;
}
