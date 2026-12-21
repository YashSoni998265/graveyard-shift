// The email digest through Resend's HTTP API: one POST with a bearer key and no package of its own; it never throws,
// and no error shows the key or the address.
import { describe, expect, it } from 'vitest';
import { DEFAULT_FROM, RESEND_URL, sendEmail } from '../../src/tools/email.ts';

interface Sent {
  readonly url: string;
  readonly init: { method: string; headers: Record<string, string>; body: string };
}

function fakeFetch(sent: Sent[], response: Response): typeof fetch {
  return ((url: string, init: Sent['init']) => {
    sent.push({ url, init });
    return Promise.resolve(response);
  }) as unknown as typeof fetch;
}

const KEY = 'not-a-real-resend-key';
const POST = { apiKey: KEY, to: 'me@example.com, you@example.com', subject: 'Morning report', html: '<p>hi</p>', text: 'hi' };

describe('sendEmail', () => {
  it('posts the digest to Resend with the key as a bearer token, to every address', async () => {
    const sent: Sent[] = [];
    expect(await sendEmail({ ...POST, fetch: fakeFetch(sent, Response.json({ id: 'e1' })) })).toEqual({ ok: true, status: 200 });
    expect(sent[0]?.url).toBe(RESEND_URL);
    expect(sent[0]?.init.method).toBe('POST');
    expect(sent[0]?.init.headers).toEqual({ Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' });
    expect(JSON.parse(sent[0]?.init.body ?? '{}')).toEqual({ from: DEFAULT_FROM, to: ['me@example.com', 'you@example.com'], subject: 'Morning report', html: '<p>hi</p>', text: 'hi' });
    await sendEmail({ ...POST, from: 'Crew <crew@example.org>', fetch: fakeFetch(sent, Response.json({ id: 'e2' })) });
    expect(JSON.parse(sent[1]?.init.body ?? '{}')).toMatchObject({ from: 'Crew <crew@example.org>' });
  });

  it("says why Resend refused, in its own words, without the key or the address", async () => {
    const refusal = Response.json({ message: 'You can only send testing emails to your own address (me@example.com).' }, { status: 403 });
    expect(await sendEmail({ ...POST, fetch: fakeFetch([], refusal) })).toEqual({
      ok: false,
      status: 403,
      error: 'Resend answered 403: You can only send testing emails to your own address (<hidden>).',
    });
    expect(await sendEmail({ ...POST, fetch: fakeFetch([], new Response('not json', { status: 500 })) })).toEqual({ ok: false, status: 500, error: 'Resend answered 500' });
  });

  it('never throws: a network error is said, without the key', async () => {
    const broken = (() => Promise.reject(new Error(`fetch failed for ${KEY}`))) as unknown as typeof fetch;
    expect(await sendEmail({ ...POST, fetch: broken })).toEqual({ ok: false, error: 'fetch failed for <hidden>' });
  });
});
