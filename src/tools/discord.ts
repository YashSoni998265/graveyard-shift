// The morning report's short version on Discord (docs/morning-report.md): one message to the webhook in
// DISCORD_WEBHOOK_URL (report.discord_webhook_env), with the voice note attached when there is one. The webhook URL is a
// secret: it comes from .env through Secrets, and no message or error ever shows it.
//
// Discord's limits (discord-api-docs, "Create Message" and "Embed Limits"): a message's content holds at most 2000
// characters; its embeds at most 6000 in all, at most 4096 in one description; a request at most 25 MiB, and a file at
// most 10 MiB on a server without boosts. A short version longer than the content goes on, line by line, in one embed
// of the same message; a voice note too big to attach is left off, and the result says so.
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';

export interface DiscordPost {
  readonly webhookUrl: string;
  /** The message: at most 2000 characters in its content, the rest in one embed (at most 4096 more). */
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
  /** Why the file was not attached, when it was too big. */
  readonly attachmentSkipped?: string;
}

export const DISCORD_MAX_CHARS = 2000;
export const DISCORD_MAX_EMBED_CHARS = 4096;
/** The largest file a webhook can attach on a server without boosts. */
export const DISCORD_MAX_FILE_BYTES = 10 * 1024 * 1024;

export interface DiscordPayload {
  readonly content: string;
  readonly embeds?: readonly { readonly description: string }[];
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}\u2026` : text;
}

/**
 * The message within Discord's limits: whole lines in the content while they fit, the rest in one embed. In an embed a
 * link needs no `<…>` to keep its preview away (embeds show none), so the brackets go.
 */
export function discordPayload(text: string): DiscordPayload {
  if (text.length <= DISCORD_MAX_CHARS) return { content: text };
  const lines = text.split('\n');
  let content = '';
  let index = 0;
  for (; index < lines.length; index += 1) {
    const next = index === 0 ? (lines[0] ?? '') : `${content}\n${lines[index] ?? ''}`;
    if (next.length > DISCORD_MAX_CHARS) break;
    content = next;
  }
  // One first line longer than the content is cut, and the rest still goes in the embed.
  if (index === 0) {
    content = cut(lines[0] ?? '', DISCORD_MAX_CHARS);
    index = 1;
  }
  const rest = lines
    .slice(index)
    .join('\n')
    .replaceAll(/\]\(<([^>\s]+)>\)/g, ']($1)');
  return rest.trim() === '' ? { content } : { content, embeds: [{ description: cut(rest, DISCORD_MAX_EMBED_CHARS) }] };
}

/** Posts one message (multipart, so a file can go with it). Never throws. */
export async function postToDiscord(post: DiscordPost): Promise<DiscordResult> {
  const form = new FormData();
  form.append('payload_json', JSON.stringify({ ...discordPayload(post.content), allowed_mentions: { parse: [] } }));
  let skipped: string | undefined;
  try {
    if (post.attachmentPath !== undefined) {
      const bytes = statSync(post.attachmentPath).size;
      if (bytes > DISCORD_MAX_FILE_BYTES) {
        skipped = `${basename(post.attachmentPath)} is ${(bytes / 1024 / 1024).toFixed(1)} MiB, over Discord's 10 MiB`;
      } else {
        form.append('files[0]', new Blob([readFileSync(post.attachmentPath)], { type: 'audio/mp4' }), basename(post.attachmentPath));
      }
    }
    const response = await (post.fetch ?? fetch)(post.webhookUrl, { method: 'POST', body: form });
    const extra = skipped === undefined ? {} : { attachmentSkipped: skipped };
    return response.ok ? { ok: true, status: response.status, ...extra } : { ok: false, status: response.status, error: `Discord answered ${String(response.status)}`, ...extra };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message.replaceAll(post.webhookUrl, '<webhook>') };
  }
}
