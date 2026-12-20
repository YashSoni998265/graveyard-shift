// Writes a run's morning report (docs/morning-report.md): the facts from the run's records, the Reporter agent's words
// (checked number by number), runs/<run>/morning-report.md, and beside it the short version (morning-report-short.md)
// and the voice note (morning-report.m4a), saved every time so both can be shown; the short version goes to Discord
// with the voice note when the webhook is set. The night's report step calls it after the end; `npm run report` calls
// it for any finished run.
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Secrets } from '../env.ts';
import { type ReporterResult, reporterWords } from '../roles/reporter.ts';
import type { ApprovalInbox, MutantDecision } from '../state/approvals.ts';
import type { NightBudget } from '../state/budget.ts';
import { type DiscordResult, postToDiscord } from '../tools/discord.ts';
import { VOICE_FILE, type VoiceResult, makeVoiceNote } from '../tools/voice.ts';
import type { Tracing } from '../tracing.ts';
import { type RunFacts, approvalKeys, computeFacts } from './facts.ts';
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

export async function writeMorningReport(options: MorningReportOptions): Promise<MorningReportResult> {
  const { decisions, why: inboxWhy } = await decisionsOf(options.runDir, options.inbox);
  const facts = computeFacts(options.runDir, decisions === undefined ? {} : { decisions });
  const factsText = renderReport(facts);
  let chosen: ReporterResult = { words: factsOnlyWords(facts), by: 'facts', why: 'the Reporter agent was not asked (--no-model)' };
  if (options.useModel !== false) {
    chosen = await (options.words ?? ((f, text) => reporterWords(f, text, { model: options.model, secrets: options.secrets, ...budgetAndTracing(options) })))(facts, factsText);
  }
  const markdown = withoutHome(renderReport(facts, chosen.words));
  const path = join(options.runDir, REPORT_FILE);
  writeFileSync(path, markdown);
  const discord = withoutHome(renderDiscord(facts, chosen.words));
  const shortPath = join(options.runDir, SHORT_REPORT_FILE);
  writeFileSync(shortPath, `${discord}\n`);
  // The voice note is made every time, posted or not, so the run folder always holds all three formats.
  const voice = await (options.makeVoiceNote ?? makeVoiceNote)({ script: voiceScript(facts, chosen.words), dir: options.runDir });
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
  return `morning report written: ${withoutHome(result.path)} (${words}); ${posted}; ${saved}`;
}
