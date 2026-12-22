// The morning report's email digest (docs/morning-report.md): one email through Resend's HTTP API
// (POST https://api.resend.com/emails, a bearer key), with no package of its own. The key (RESEND_API_KEY) and the
// address (REPORT_EMAIL_TO) are secrets from .env: no message or error ever shows either. The voice note goes with it as
// an attachment (Resend's `attachments`, each file base64).
import { readFileSync } from 'node:fs';

export const RESEND_URL = 'https://api.resend.com/emails';
/** Resend's own sender for an account without a verified domain: it delivers to the account's own address. */
export const DEFAULT_FROM = 'Graveyard Shift <onboarding@resend.dev>';

export interface EmailPost {
  readonly apiKey: string;
  /** One address, or several separated by commas. */
  readonly to: string;
  readonly from?: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  /** Files to attach (the voice note), read and sent base64 as Resend expects them. */
  readonly attachments?: readonly { readonly filename: string; readonly path: string }[];
  readonly fetch?: typeof fetch;
}

export interface EmailResult {
  readonly ok: boolean;
  readonly status?: number;
  /** Why it failed, without the key or the address. */
  readonly error?: string;
}

/** The text with every secret in it replaced. */
function hidden(text: string, post: EmailPost): string {
  const secrets = [post.apiKey, post.to, ...post.to.split(',').map((item) => item.trim())].filter((item) => item.length >= 3);
  return secrets.reduce((plain, secret) => plain.replaceAll(secret, '<hidden>'), text);
}

/** Resend's own words for a refusal (`{"message": "…"}`), short. */
async function refusal(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { message?: unknown };
    return typeof body.message === 'string' ? `: ${body.message.slice(0, 200)}` : '';
  } catch {
    return '';
  }
}

/** Sends one email. Never throws. */
export async function sendEmail(post: EmailPost): Promise<EmailResult> {
  const to = post.to
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
  try {
    const attachments = (post.attachments ?? []).map((file) => ({ filename: file.filename, content: readFileSync(file.path).toString('base64') }));
    const response = await (post.fetch ?? fetch)(RESEND_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${post.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: post.from ?? DEFAULT_FROM, to, subject: post.subject, html: post.html, text: post.text, ...(attachments.length === 0 ? {} : { attachments }) }),
    });
    if (response.ok) return { ok: true, status: response.status };
    return { ok: false, status: response.status, error: hidden(`Resend answered ${String(response.status)}${await refusal(response)}`, post) };
  } catch (error) {
    return { ok: false, error: hidden(error instanceof Error ? error.message : String(error), post) };
  }
}
