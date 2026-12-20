// The morning report's short version on Discord (docs/morning-report.md): one message to the webhook in
// DISCORD_WEBHOOK_URL (report.discord_webhook_env), with the voice note attached when there is one. The webhook URL is a
// secret: it comes from .env through Secrets, and no message or error ever shows it.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

export interface DiscordPost {
  readonly webhookUrl: string;
  /** At most 2000 characters (Discord's limit); longer text is cut. */
  readonly content: string;
  /** A file to attach: the voice note. */
  readonly attachmentPath?: string;
  readonly fetch?: typeof fetch;
}

export interface DiscordResult {
  readonly ok: boolean;
  readonly status?: number;
  /** Why it failed, without the webhook URL. */
  readonly error?: string;
}

export const DISCORD_MAX_CHARS = 2000;

/** Posts one message (multipart, so a file can go with it). Never throws. */
export async function postToDiscord(post: DiscordPost): Promise<DiscordResult> {
  const content = post.content.length > DISCORD_MAX_CHARS ? `${post.content.slice(0, DISCORD_MAX_CHARS - 1)}\u2026` : post.content;
  const form = new FormData();
  form.append('payload_json', JSON.stringify({ content, allowed_mentions: { parse: [] } }));
  try {
    if (post.attachmentPath !== undefined) {
      form.append('files[0]', new Blob([readFileSync(post.attachmentPath)], { type: 'audio/mp4' }), basename(post.attachmentPath));
    }
    const response = await (post.fetch ?? fetch)(post.webhookUrl, { method: 'POST', body: form });
    return response.ok ? { ok: true, status: response.status } : { ok: false, status: response.status, error: `Discord answered ${String(response.status)}` };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message.replaceAll(post.webhookUrl, '<webhook>') };
  }
}
