import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchTwilioRecording, RecordingFetchError } from './twilio-recording.js';

/**
 * Tests for the Twilio recording fetch (Stream 4 F7 C).
 *
 * Every case here is a way to silently lose someone's voicemail, which is why
 * the retry ladder exists: Twilio fires the recording webhook the moment the
 * caller hangs up, sometimes beating its own media store, and a transport blip
 * on one attempt says nothing about the next.
 */

process.env.LOG_LEVEL = 'silent';

const originalFetch = globalThis.fetch;
const originalSid = process.env.TWILIO_ACCOUNT_SID;
const originalToken = process.env.TWILIO_AUTH_TOKEN;

const URL_NO_EXT = 'https://api.twilio.com/2010-04-01/Accounts/AC123/Recordings/RE1';

const audioResponse = () =>
    new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });

beforeEach(() => {
    vi.useFakeTimers();
    process.env.TWILIO_ACCOUNT_SID = 'AC123';
    process.env.TWILIO_AUTH_TOKEN = 'secret';
});

afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    process.env.TWILIO_ACCOUNT_SID = originalSid;
    process.env.TWILIO_AUTH_TOKEN = originalToken;
});

/** Drive the fetch + the backoff sleeps to completion under fake timers. */
async function run(promise: Promise<unknown>) {
    const settled = promise.then(
        (v) => ({ ok: true as const, v }),
        (e) => ({ ok: false as const, e }),
    );
    await vi.runAllTimersAsync();
    return settled;
}

describe('fetchTwilioRecording', () => {
    it('asks for .mp3 with basic auth and returns the bytes as an audio/mpeg blob', async () => {
        const fetchMock = vi.fn(async () => audioResponse());
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        const result = await run(fetchTwilioRecording(URL_NO_EXT));

        expect(result.ok).toBe(true);
        const blob = (result as { v: Blob }).v;
        expect(blob.type).toBe('audio/mpeg');
        expect(blob.size).toBe(3);

        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(`${URL_NO_EXT}.mp3`);
        expect((init.headers as Record<string, string>).authorization).toBe(
            `Basic ${Buffer.from('AC123:secret').toString('base64')}`,
        );
    });

    it('does not double-suffix a url that already names a format', async () => {
        const fetchMock = vi.fn(async () => audioResponse());
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        await run(fetchTwilioRecording(`${URL_NO_EXT}.wav`));

        expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(`${URL_NO_EXT}.wav`);
    });

    it('retries the 404 race — Twilio fires the webhook before its media store settles', async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(new Response('', { status: 404 }))
            .mockResolvedValueOnce(new Response('', { status: 404 }))
            .mockResolvedValueOnce(audioResponse());
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        const result = await run(fetchTwilioRecording(URL_NO_EXT));

        expect(result.ok).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    // The fix from the Gemini review on #731: without this, one network blip on
    // the first attempt defeated the whole retry ladder and lost the voicemail.
    it('retries a transport failure (network blip / timeout), not just a 404', async () => {
        const fetchMock = vi
            .fn()
            .mockRejectedValueOnce(new Error('ECONNRESET'))
            .mockResolvedValueOnce(audioResponse());
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        const result = await run(fetchTwilioRecording(URL_NO_EXT));

        expect(result.ok).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('retries a zero-byte 200 — an empty blob would land as a silent, unplayable voicemail', async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(new Response(new Uint8Array([]), { status: 200 }))
            .mockResolvedValueOnce(audioResponse());
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        const result = await run(fetchTwilioRecording(URL_NO_EXT));

        expect(result.ok).toBe(true);
        expect((result as { v: Blob }).v.size).toBe(3);
    });

    it('fails fast on a non-404 error — a 401 will not fix itself by waiting', async () => {
        const fetchMock = vi.fn(async () => new Response('', { status: 401 }));
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        const result = await run(fetchTwilioRecording(URL_NO_EXT));

        expect(result.ok).toBe(false);
        expect((result as { e: RecordingFetchError }).e.status).toBe(401);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('gives up after the retry budget, reporting the transport cause when we never reached Twilio', async () => {
        const fetchMock = vi.fn().mockRejectedValue(new Error('EAI_AGAIN'));
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        const result = await run(fetchTwilioRecording(URL_NO_EXT));

        expect(result.ok).toBe(false);
        // "could not be fetched … EAI_AGAIN", NOT "still unavailable" — the two
        // point at completely different things to go look at.
        expect((result as { e: Error }).e.message).toContain('could not be fetched');
        expect((result as { e: Error }).e.message).toContain('EAI_AGAIN');
        expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    it('rejects a non-HTTPS recording URL to prevent credential exposure in cleartext', async () => {
        const result = await run(fetchTwilioRecording('http://api.twilio.com/2010-04-01/Accounts/AC123/Recordings/RE1'));
        expect(result.ok).toBe(false);
        expect((result as { e: RecordingFetchError }).e.status).toBe(400);
        expect((result as { e: RecordingFetchError }).e.message).toContain('HTTPS');
    });

    it('rejects an off-domain recording URL to prevent credential exfiltration', async () => {
        const result = await run(fetchTwilioRecording('https://attacker.example.com/2010-04-01/Accounts/AC123/Recordings/RE1'));
        expect(result.ok).toBe(false);
        expect((result as { e: RecordingFetchError }).e.status).toBe(400);
        expect((result as { e: RecordingFetchError }).e.message).toContain('api.twilio.com');
    });

    it('rejects a recording URL pointing to a non-recording endpoint', async () => {
        const result = await run(fetchTwilioRecording('https://api.twilio.com/2010-04-01/Accounts/AC123/Messages/SM1'));
        expect(result.ok).toBe(false);
        expect((result as { e: RecordingFetchError }).e.status).toBe(400);
        expect((result as { e: RecordingFetchError }).e.message).toContain('recording resource');
    });
});
