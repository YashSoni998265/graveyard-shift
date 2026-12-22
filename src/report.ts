// `npm run report -- <run folder>`: writes the morning report of any finished run from its folder (docs/morning-report.md),
// for example Run 1, which ended before the Reporter existed. The night writes its own report after its end time.
//
//   npm run report -- runs/2026-12-19 [--config <graveyard.yml>] [--no-model] [--no-post]
//
// --config names the settings for models.reporter, report.discord_webhook_env and report.voice (graveyard.yml by default);
// --no-model keeps the facts-only wording; --no-post writes the report without posting it to Discord.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CONFIG_ROOT, DEFAULT_CONFIG_PATH, loadConfig } from './config.ts';
import { Secrets } from './env.ts';
import { EVENTS_FILE } from './log.ts';
import { type MorningReportOptions, type MorningReportResult, describeReport, writeMorningReport } from './report/morning-report.ts';
import { APPROVALS_FILE, ApprovalInbox } from './state/approvals.ts';
import { futureAgiTracing } from './tracing.ts';
import { NetworkGuard, type NetworkWait, REPORT_NETWORK_WAIT_MAX_MS } from './workflow/network.ts';

export const REPORT_USAGE = 'usage: npm run report -- <run folder> [--config <graveyard.yml>] [--no-model] [--no-post]';

export interface ReportIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  readonly secrets?: Secrets;
  /** state/approvals.json by default. */
  readonly inboxPath?: string;
  /** Tests replace the writer. */
  readonly write?: (options: MorningReportOptions) => Promise<MorningReportResult>;
  /** The network wait; by default up to 15 minutes, looking every minute, its lines on stderr. */
  readonly network?: NetworkWait;
}

/** `npm run report`'s network wait: as the night's report waits, its lines on stderr instead of a run's log. */
export function reportNetwork(err: (line: string) => void): NetworkWait {
  return new NetworkGuard({
    log: {
      say: (_role, message) => {
        err(message);
      },
    },
    now: () => new Date(),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    maxMs: REPORT_NETWORK_WAIT_MAX_MS,
  });
}

/** Runs the command; returns the exit code. */
export async function reportMain(argv: readonly string[], io: ReportIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: { config: { type: 'string' }, 'no-model': { type: 'boolean' }, 'no-post': { type: 'boolean' } },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : String(error)}\n${REPORT_USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  const [runDir] = positionals;
  if (runDir === undefined || positionals.length > 1) {
    io.err(REPORT_USAGE);
    return 2;
  }
  if (!existsSync(join(runDir, EVENTS_FILE))) {
    io.err(`${runDir} has no ${EVENTS_FILE}: name a run folder, like runs/2026-12-19\n${REPORT_USAGE}`);
    return 2;
  }
  let config;
  try {
    config = loadConfig(values.config ?? DEFAULT_CONFIG_PATH);
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 2;
  }
  const secrets = io.secrets ?? Secrets.load();
  const tracing = values['no-model'] === true ? undefined : futureAgiTracing(secrets);
  try {
    const result = await (io.write ?? writeMorningReport)({
      runDir,
      secrets,
      model: config.models.reporter,
      way: config.models.provider,
      webhookEnv: config.report.discord_webhook_env,
      voice: config.report.voice,
      inbox: new ApprovalInbox(io.inboxPath ?? join(CONFIG_ROOT, 'state', APPROVALS_FILE)),
      useModel: values['no-model'] !== true,
      post: values['no-post'] !== true,
      network: io.network ?? reportNetwork(io.err),
      ...(tracing === undefined ? {} : { tracing }),
    });
    if (result.inboxWhy !== undefined) io.err(`the approval inbox could not be read (${result.inboxWhy}); the report says nothing about decisions since`);
    io.out(describeReport(result, config.report.discord_webhook_env));
    return result.posted === undefined || result.posted.ok ? 0 : 1;
  } finally {
    await tracing?.flush();
  }
}

const script = process.argv[1];
if (script !== undefined && resolve(script) === fileURLToPath(import.meta.url)) {
  process.exitCode = await reportMain(process.argv.slice(2), {
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
  });
}
