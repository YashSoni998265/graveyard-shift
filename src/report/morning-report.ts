// Writes a run's morning report (docs/morning-report.md): the facts from the run's records, the Reporter agent's words
// and comic strip (checked number by number), runs/<run>/morning-report.md, and beside it the short version
// (morning-report-short.md), the voice note the Reporter reads in one voice (morning-report.m4a, its script in
// morning-report-voice.txt) and the email digest (morning-report-email.html), saved every time so all can be shown.
// The short version goes to Discord with the voice note when the webhook is set, and by email through Resend when
// RESEND_API_KEY and REPORT_EMAIL_TO are set; a failed email never fails the report. The night's report step calls
// it after the end; `npm run report` calls it for any finished run.
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Secrets } from '../env.ts';
import { type ReporterResult, numbersIn, reporterWords } from '../roles/reporter.ts';
import type { ApprovalInbox, MutantDecision } from '../state/approvals.ts';
import type { NightBudget } from '../state/budget.ts';
import { type DiscordEmbed, type DiscordResult, discordLimits, discordPayload, postToDiscord } from '../tools/discord.ts';
import { GitHubRepo } from '../tools/github.ts';
import { type NetworkWait, networkError } from '../workflow/network.ts';
import type { ModelProviderName } from '../config.ts';
import { type EmailResult, sendEmail } from '../tools/email.ts';
import { VOICE_FILE, type VoiceResult, makeVoiceNote } from '../tools/voice.ts';
import type { Tracing } from '../tracing.ts';
import { renderEmail } from './email.ts';
import { FACT_PART_WORDS, type FactPart, type FactsOptions, type RunFacts, approvalKeys, checkKey, computeFacts, unexplainedChecks, whyOf } from './facts.ts';
import { renderReport } from './render.ts';
import { type ShortReport, type VoiceLine, discordEmbeds, discordText, factsOnlyWords, shortReport, voiceLines } from './short.ts';

export const REPORT_FILE = 'morning-report.md';
/** The short version, as Discord gets it. */
export const SHORT_REPORT_FILE = 'morning-report-short.md';
/** The voice note's script, as it was read. */
export const VOICE_SCRIPT_FILE = 'morning-report-voice.txt';
/** The email digest, as the email holds it. */
export const EMAIL_FILE = 'morning-report-email.html';
/** The Discord message as it is posted (its text and its card), without the webhook. */
export const DISCORD_FILE = 'morning-report-discord.json';
/** The .env names of the email digest: Resend's key, the address, and (optional) the sender. */
export const EMAIL_KEY_ENV = 'RESEND_API_KEY';
export const EMAIL_TO_ENV = 'REPORT_EMAIL_TO';
export const EMAIL_FROM_ENV = 'REPORT_EMAIL_FROM';

export interface MorningReportOptions {
  readonly runDir: string;
  readonly secrets: Secrets;
  /** models.reporter. */
  readonly model: string;
  /** models.provider: how the Reporter reaches its model; Anthropic's API by default. */
  readonly way?: ModelProviderName;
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
  /** Why nothing is posted when `post` is false, for night.log: `posting is off (--no-post)` by default. */
  readonly notPostedWhy?: string;
  /** report.voice: the macOS voice that reads the voice note (Samantha by default). */
  readonly voice?: string;
  /** Tests replace the agent, Discord and the voice note. */
  readonly words?: (facts: RunFacts, factsText: string) => Promise<ReporterResult>;
  readonly postToDiscord?: typeof postToDiscord;
  readonly makeVoiceNote?: typeof makeVoiceNote;
  readonly sendEmail?: typeof sendEmail;
  /**
   * Why a failed check failed, in its own words (its annotation on GitHub), for a run whose records do not keep it;
   * gh by default. Undefined when GitHub says nothing or cannot be read: the report then names the check alone.
   */
  readonly readCheckWhy?: (check: { readonly prUrl: string; readonly sha: string; readonly name: string }) => Promise<string | undefined>;
  /** The clock, for "written again at …". */
  readonly now?: () => Date;
  /**
   * Waits for the network when the Reporter, the Discord post or the email fails because it is down (up to 15 minutes
   * in the night), then tries again. Without it, a failure is said and the report stands.
   */
  readonly network?: NetworkWait;
}

export interface MorningReportResult {
  readonly path: string;
  /** Where the short version is saved. */
  readonly shortPath: string;
  readonly facts: RunFacts;
  readonly markdown: string;
  readonly discord: string;
  /** The card under the Discord text: the pull requests' links. */
  readonly embeds: readonly DiscordEmbed[];
  /** Where the message breaks Discord's limits; empty when it fits. */
  readonly discordProblems: readonly string[];
  readonly wordsBy: 'agent' | 'facts';
  readonly wordsWhy?: string;
  /** The provider's stop reason, when the Reporter's last answer was cut off at its output limit. */
  readonly wordsStopReason?: string;
  /** Undefined when nothing was posted (no webhook, or posting is off). */
  readonly posted?: DiscordResult;
  /** The voice note, made every time (or why not, on a machine without macOS say). */
  readonly voice: VoiceResult;
  /** The script's lines, as they were read (or would be, where no note could be made). */
  readonly voiceLines: readonly string[];
  /** Undefined when no email was sent (not set up, or posting is off). */
  readonly emailed?: EmailResult;
  /** Why no email was sent, when none was. */
  readonly notEmailed?: string;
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
    const network = options.network === undefined ? {} : { network: options.network };
    return await (options.words ?? ((f, text) => reporterWords(f, text, { model: options.model, secrets: options.secrets, ...(options.way === undefined ? {} : { way: options.way }), ...budgetAndTracing(options), ...network })))(facts, factsText);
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

/** The repo of a pull request's address: `github.com/o/n` for `https://github.com/o/n/pull/3`. */
function repoOfPr(prUrl: string): string {
  return /^https:\/\/(github\.com\/[\w.-]+\/[\w.-]+)\/pull\/\d+/.exec(prUrl)?.[1] ?? '';
}

/** gh's reading of why a check failed. */
async function ghCheckWhy(check: { readonly prUrl: string; readonly sha: string; readonly name: string }): Promise<string | undefined> {
  const repo = repoOfPr(check.prUrl);
  return repo === '' ? undefined : new GitHubRepo(repo).failedCheckWhy(check.sha, check.name);
}

/**
 * The facts, with why each failed check failed read from GitHub where the records do not keep it (a run from before
 * the crew recorded the check's annotation, like Run 3's #15). A read that fails leaves the check named alone.
 */
async function factsOf(options: MorningReportOptions, base: FactsOptions): Promise<RunFacts> {
  const facts = computeFacts(options.runDir, base);
  const missing = unexplainedChecks(facts);
  if (missing.length === 0) return facts;
  const read = options.readCheckWhy ?? ghCheckWhy;
  const whys = new Map<string, string>();
  for (const check of missing) {
    try {
      const why = await read(check);
      if (why !== undefined) whys.set(checkKey(check.prUrl, check.sha, check.name), why);
    } catch {
      // GitHub could not say: the check is named alone.
    }
  }
  return whys.size === 0 ? facts : computeFacts(options.runDir, { ...base, checkWhys: whys });
}

async function writeAll(options: MorningReportOptions, onWritten: () => void): Promise<MorningReportResult> {
  const { decisions, why: inboxWhy } = await decisionsOf(options.runDir, options.inbox);
  const base: FactsOptions = { ...(decisions === undefined ? {} : { decisions }), writtenAt: (options.now?.() ?? new Date()).toISOString() };
  const before = await factsOf(options, base);
  const factsText = renderReport(before);
  const chosen = await wordsOf(options, before, factsText);
  // The Reporter's own call is known only once it answered: the cost and its hour count it from here on.
  const facts = chosen.by === 'agent' || options.useModel !== false ? await factsOf(options, base) : before;
  const short = shortReport(facts, chosen.words);
  const markdown = withoutHome(renderReport(facts, chosen.words, short));
  const path = join(options.runDir, REPORT_FILE);
  writeFileSync(path, markdown);
  onWritten();
  const discord = withoutHome(orSaid('short version', () => discordText(short)));
  const embeds = discordEmbeds(short);
  const discordProblems = discordLimits(discordPayload(discord, embeds));
  const shortPath = join(options.runDir, SHORT_REPORT_FILE);
  writeFileSync(shortPath, `${discord}\n`);
  writeFileSync(join(options.runDir, DISCORD_FILE), `${JSON.stringify(discordPayload(discord, embeds), null, 2)}\n`);
  // The voice note is made every time, posted or not, so the run folder always holds every format.
  const lines = spokenLines(short, discord);
  let voice: VoiceResult;
  try {
    voice = await (options.makeVoiceNote ?? makeVoiceNote)({ lines, dir: options.runDir, ...(options.voice === undefined ? {} : { voice: options.voice }) });
  } catch (error) {
    voice = { made: false, why: whyOf(error) };
  }
  // The script as it was read: without the lines the recording left out to fit.
  const read = voice.made && voice.spoken !== undefined ? voice.spoken : lines.map((line) => line.text);
  writeFileSync(join(options.runDir, VOICE_SCRIPT_FILE), withoutHome(`${read.join('\n')}\n`));
  const digest = renderEmail(facts, short, discord);
  writeFileSync(join(options.runDir, EMAIL_FILE), digest.html);
  const result: MorningReportResult = {
    path,
    shortPath,
    facts,
    markdown,
    discord,
    embeds,
    discordProblems,
    voice,
    voiceLines: read,
    wordsBy: chosen.by,
    ...(chosen.why === undefined ? {} : { wordsWhy: chosen.why }),
    ...(chosen.stopReason === undefined ? {} : { wordsStopReason: chosen.stopReason }),
    ...(inboxWhy === undefined ? {} : { inboxWhy }),
  };
  if (options.post === false) {
    const why = options.notPostedWhy ?? 'posting is off (--no-post)';
    return { ...result, notPosted: why, notEmailed: why };
  }
  const posted = await discordPost(options, discord, embeds, voice);
  const email = await emailDigest(options, digest, voice);
  return { ...result, ...posted, ...email };
}

/**
 * The script's lines, with the numbers of the short version only: a line holding a number the short version does not
 * say is left out of the note (it would make the two disagree); a line that is never left out (the fixes, what needs
 * you) says its plain words instead, with no number.
 */
export function spokenLines(report: ShortReport, short: string): VoiceLine[] {
  const allowed = new Set(numbersIn(short));
  const checked = (text: string): boolean => numbersIn(text).every((number) => allowed.has(number));
  try {
    return voiceLines(report).flatMap((line) => {
      if (checked(line.text)) return [line];
      return line.keep && line.plain !== undefined ? [{ ...line, text: line.plain }] : [];
    });
  } catch (error) {
    return [{ topic: 'opening', text: `This is the Graveyard Shift's Reporter. The voice note could not be written: ${whyOf(error)}. The written report has it all.`, keep: true, drop: 0 }];
  }
}

/** The Discord post; no webhook: nothing is posted, quietly. */
async function discordPost(options: MorningReportOptions, discord: string, embeds: readonly DiscordEmbed[], voice: VoiceResult): Promise<Pick<MorningReportResult, 'posted' | 'notPosted'>> {
  const webhook = options.secrets.get(options.webhookEnv);
  if (webhook === undefined) return { notPosted: `${options.webhookEnv} is not set` };
  const post = (): Promise<DiscordResult> =>
    (options.postToDiscord ?? postToDiscord)({ webhookUrl: webhook, content: discord, ...(embeds.length === 0 ? {} : { embeds }), ...(voice.made ? { attachmentPath: voice.path } : {}) });
  return { posted: await afterNetwork(options.network, 'the Discord post', post) };
}

/**
 * Sends once; when it failed because the network is down, waits for the network (up to 15 minutes in the night) and
 * sends again. It never throws: a failure that is not the network's, or a network that stays down, is returned as it is.
 */
export async function afterNetwork<T extends { readonly ok: boolean; readonly error?: string }>(network: NetworkWait | undefined, what: string, send: () => Promise<T>): Promise<T> {
  for (;;) {
    const result = await send();
    const down = result.ok ? undefined : networkError(result.error ?? '');
    if (down === undefined || network === undefined || !(await network.waitForNetwork(what, down))) return result;
  }
}

/** The email digest through Resend, when its key and address are set. It never throws: a failure is only said. */
async function emailDigest(options: MorningReportOptions, digest: ReturnType<typeof renderEmail>, voice: VoiceResult): Promise<Pick<MorningReportResult, 'emailed' | 'notEmailed'>> {
  const apiKey = options.secrets.get(EMAIL_KEY_ENV);
  const to = options.secrets.get(EMAIL_TO_ENV);
  if (apiKey === undefined || to === undefined) return { notEmailed: `${EMAIL_KEY_ENV} and ${EMAIL_TO_ENV} are not both set` };
  const from = options.secrets.get(EMAIL_FROM_ENV);
  const attachments = voice.made ? [{ filename: VOICE_FILE, path: voice.path }] : [];
  const send = async (): Promise<EmailResult> => {
    try {
      return await (options.sendEmail ?? sendEmail)({ apiKey, to, ...(from === undefined ? {} : { from }), ...digest, ...(attachments.length === 0 ? {} : { attachments }) });
    } catch (error) {
      // Even a sender that throws must not fail the report; its words are kept clear of the key and the address.
      return { ok: false, error: whyOf(error).replaceAll(apiKey, '<hidden>').replaceAll(to, '<hidden>') };
    }
  };
  return { emailed: await afterNetwork(options.network, 'the email digest', send) };
}

function budgetAndTracing(options: MorningReportOptions): { budget?: NightBudget; tracing?: Tracing } {
  return { ...(options.budget === undefined ? {} : { budget: options.budget }), ...(options.tracing === undefined ? {} : { tracing: options.tracing }) };
}

/** One line for night.log and the command line: where the report is, whose words, and whether it was posted. */
export function describeReport(result: MorningReportResult, webhookEnv: string): string {
  const words = result.wordsBy === 'agent' ? 'words by the Reporter agent, every number checked against the facts' : `facts-only wording (${result.wordsWhy ?? 'no reason'})`;
  let posted = `not posted: ${result.notPosted ?? `${webhookEnv} is not set`}`;
  if (result.posted !== undefined) {
    const attached = result.voice.made && result.posted.attachmentSkipped === undefined;
    const voice = attached ? 'with the voice note' : `without a voice note${result.posted.attachmentSkipped === undefined ? '' : ` (${result.posted.attachmentSkipped})`}`;
    posted = result.posted.ok ? `posted to Discord ${voice}` : `Discord post failed: ${result.posted.error ?? 'unknown error'}`;
  }
  let emailed = `not emailed: ${result.notEmailed ?? 'not set up'}`;
  if (result.emailed !== undefined) emailed = result.emailed.ok ? 'emailed the digest' : `email failed (the report stands): ${result.emailed.error ?? 'unknown error'}`;
  const voice = result.voice;
  const seconds = voice.made && voice.seconds !== undefined ? ` (${voice.seconds.toFixed(1)} s, read by ${voice.voice ?? 'the Reporter'})` : '';
  const missing = voice.made && voice.missingVoice !== undefined ? `; ${voice.missingVoice} is not installed, so the Mac's default voice read it` : '';
  const dropped = voice.made && voice.dropped !== undefined ? `; left out to fit in 45 s: ${voice.dropped.map((line) => `“${line}”`).join(', ')}` : '';
  const saved = result.voice.made
    ? `saved ${SHORT_REPORT_FILE} (${String(result.discord.length)} characters), ${DISCORD_FILE}, ${VOICE_FILE}${seconds}${missing}${dropped}, ${VOICE_SCRIPT_FILE} and ${EMAIL_FILE} beside it`
    : `saved ${SHORT_REPORT_FILE} (${String(result.discord.length)} characters), ${DISCORD_FILE}, ${VOICE_SCRIPT_FILE} and ${EMAIL_FILE} beside it; no voice note (${result.voice.why})`;
  const limits = result.discordProblems.length === 0 ? '' : `; the Discord message breaks Discord's limits: ${result.discordProblems.join('; ')}`;
  const unknown = Object.entries(result.facts.unknown ?? {}).map(([part, why]) => `${FACT_PART_WORDS[part as FactPart]} (${why})`);
  const gaps = unknown.length === 0 ? '' : `; could not work out ${unknown.join(', ')}, and the report says so where they go`;
  return `morning report written: ${withoutHome(result.path)} (${words}); ${posted}; ${emailed}; ${saved}${limits}${gaps}`;
}
