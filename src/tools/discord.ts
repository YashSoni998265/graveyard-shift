// The morning report's short version on Discord (docs/morning-report.md): one message to the webhook in
// DISCORD_WEBHOOK_URL (report.discord_webhook_env), with the voice note attached when there is one. The webhook URL is a
// secret: it comes from .env through Secrets, and no message or error ever shows it.
//
// Discord's limits (discord-api-docs, "Create Message" and "Embed Limits"): a message's content holds at most 2000
// characters; at most 10 embeds, their text at most 6000 characters in all, a title at most 256, a description at most
// 4096, at most 25 fields, a field's name at most 256 and its value at most 1024; a request at most 25 MiB, and a file at
// most 10 MiB on a server without boosts. The short version keeps its text under 2000 and puts the pull requests' links
// in an embed card under it; a text that is still longer goes on, line by line, in one more embed of the same message;
// a voice note too big to attach is left off, and the result says so. `discordLimits` checks a message against them all.
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';

/** One embed card: a title, a colour and fields (each a name and a value). */
export interface DiscordEmbed {
  readonly title?: string;
  readonly description?: string;
  readonly color?: number;
  readonly fields?: readonly { readonly name: string; readonly value: string; readonly inline?: boolean }[];
}

export interface DiscordPost {
  readonly webhookUrl: string;
  /** The message: at most 2000 characters in its content, the rest in one embed (at most 4096 more). */
  readonly content: string;
  /** Embed cards under the text: the pull requests' links. */
  readonly embeds?: readonly DiscordEmbed[];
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
export const DISCORD_MAX_EMBEDS = 10;
export const DISCORD_MAX_EMBED_TOTAL = 6000;
export const DISCORD_MAX_TITLE = 256;
export const DISCORD_MAX_FIELDS = 25;
export const DISCORD_MAX_FIELD_NAME = 256;
export const DISCORD_MAX_FIELD_VALUE = 1024;
/** The largest file a webhook can attach on a server without boosts. */
export const DISCORD_MAX_FILE_BYTES = 10 * 1024 * 1024;

export interface DiscordPayload {
  readonly content: string;
  readonly embeds?: readonly DiscordEmbed[];
}

/** Every way a message breaks Discord's limits, in plain words; empty when it fits. */
export function discordLimits(payload: DiscordPayload): string[] {
  const problems: string[] = [];
  if (payload.content.length > DISCORD_MAX_CHARS) problems.push(`the text has ${String(payload.content.length)} characters, over ${String(DISCORD_MAX_CHARS)}`);
  const embeds = payload.embeds ?? [];
  if (embeds.length > DISCORD_MAX_EMBEDS) problems.push(`${String(embeds.length)} embeds, over ${String(DISCORD_MAX_EMBEDS)}`);
  let total = 0;
  embeds.forEach((embed, index) => {
    const which = `embed ${String(index + 1)}`;
    const fields = embed.fields ?? [];
    if ((embed.title ?? '').length > DISCORD_MAX_TITLE) problems.push(`${which}: its title is over ${String(DISCORD_MAX_TITLE)} characters`);
    if ((embed.description ?? '').length > DISCORD_MAX_EMBED_CHARS) problems.push(`${which}: its description is over ${String(DISCORD_MAX_EMBED_CHARS)} characters`);
    if (fields.length > DISCORD_MAX_FIELDS) problems.push(`${which}: ${String(fields.length)} fields, over ${String(DISCORD_MAX_FIELDS)}`);
    for (const field of fields) {
      if (field.name.length === 0 || field.name.length > DISCORD_MAX_FIELD_NAME) problems.push(`${which}: a field name of ${String(field.name.length)} characters`);
      if (field.value.length === 0 || field.value.length > DISCORD_MAX_FIELD_VALUE) problems.push(`${which}: a field value of ${String(field.value.length)} characters`);
      total += field.name.length + field.value.length;
    }
    total += (embed.title ?? '').length + (embed.description ?? '').length;
  });
  if (total > DISCORD_MAX_EMBED_TOTAL) problems.push(`the embeds hold ${String(total)} characters, over ${String(DISCORD_MAX_EMBED_TOTAL)}`);
  return problems;
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}\u2026` : text;
}

/**
 * The message within Discord's limits: whole lines in the content while they fit, the rest in one embed. In an embed a
 * link needs no `<…>` to keep its preview away (embeds show none), so the brackets go.
 */
export function discordPayload(text: string, cards: readonly DiscordEmbed[] = []): DiscordPayload {
  const withCards = (payload: DiscordPayload): DiscordPayload => {
    const embeds = [...(payload.embeds ?? []), ...cards].slice(0, DISCORD_MAX_EMBEDS);
    return embeds.length === 0 ? { content: payload.content } : { content: payload.content, embeds };
  };
  return withCards(textPayload(text));
}

function textPayload(text: string): DiscordPayload {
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
  form.append('payload_json', JSON.stringify({ ...discordPayload(post.content, post.embeds), allowed_mentions: { parse: [] } }));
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
