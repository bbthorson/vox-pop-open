import { describe, it, expect, vi } from 'vitest';
import { fetchExpoReceipts, sendExpoPush } from './expo-push.js';

const message = { title: 'T', body: 'B', data: { url: 'https://x', postId: 'p' }, badge: 2 };
const tok = (n: number) => `ExponentPushToken[${n}]`;

function stubFetch(handler: (body: unknown[]) => Response | Promise<Response>) {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => handler(JSON.parse(String(init?.body))));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

describe('sendExpoPush', () => {
    it('posts one message per token and returns positional results', async () => {
        const fetchMock = stubFetch((body) =>
            json({
                data: body.map((_, i) =>
                    i === 1
                        ? { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } }
                        : { status: 'ok', id: String(i) },
                ),
            }),
        );

        const results = await sendExpoPush([tok(0), tok(1), tok(2)], message, undefined);

        expect(results).toEqual([
            { success: true, ticketId: '0' },
            { success: false, errorCode: 'DeviceNotRegistered', message: 'gone' },
            { success: true, ticketId: '2' },
        ]);
        const [url, init] = fetchMock.mock.calls[0]!;
        expect(url).toBe('https://exp.host/--/api/v2/push/send');
        expect(JSON.parse(String(init?.body))[0]).toMatchObject({
            to: tok(0), title: 'T', body: 'B', badge: 2, data: { url: 'https://x', postId: 'p' },
        });
    });

    it('sends the access token as a bearer when one is configured, and none otherwise', async () => {
        const fetchMock = stubFetch((body) => json({ data: body.map(() => ({ status: 'ok' })) }));
        await sendExpoPush([tok(0)], message, 'secret');
        await sendExpoPush([tok(0)], message, undefined);
        expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get('authorization')).toBe('Bearer secret');
        expect(new Headers(fetchMock.mock.calls[1]![1]?.headers).get('authorization')).toBeNull();
    });

    it('splits more than 100 tokens across requests and keeps the order', async () => {
        const fetchMock = stubFetch((body) => json({ data: body.map(() => ({ status: 'ok' })) }));
        const tokens = Array.from({ length: 230 }, (_, i) => tok(i));

        const results = await sendExpoPush(tokens, message, undefined);

        expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).length)).toEqual([100, 100, 30]);
        expect(results).toHaveLength(230);
        expect(results.every((r) => r.success)).toBe(true);
    });

    it('fails every token in a chunk when the service answers non-2xx', async () => {
        stubFetch(() => json({ errors: [] }, 503));
        const results = await sendExpoPush([tok(0), tok(1)], message, undefined);
        expect(results.map((r) => !r.success && r.errorCode)).toEqual(['http_503', 'http_503']);
    });

    it('fails every token when the response is not the shape promised', async () => {
        stubFetch(() => json({ data: [{ status: 'ok' }] })); // one ticket for two tokens
        const results = await sendExpoPush([tok(0), tok(1)], message, undefined);
        expect(results.every((r) => !r.success && r.errorCode === null)).toBe(true);
    });

    it('folds a network failure into failed results instead of throwing', async () => {
        stubFetch(() => {
            throw new Error('connection reset');
        });
        const results = await sendExpoPush([tok(0)], message, undefined);
        expect(results).toEqual([{ success: false, errorCode: null, message: 'connection reset' }]);
    });
});

describe('fetchExpoReceipts', () => {
    it('maps the receipts Expo has, and leaves out ids it has none for yet', async () => {
        const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
            json({
                data: {
                    a: { status: 'ok' },
                    b: { status: 'error', message: 'not registered', details: { error: 'DeviceNotRegistered' } },
                },
            }),
        );
        vi.stubGlobal('fetch', fetchMock);

        const receipts = await fetchExpoReceipts(['a', 'b', 'c'], undefined);

        expect(Object.fromEntries(receipts)).toEqual({
            a: { ok: true },
            b: { ok: false, errorCode: 'DeviceNotRegistered', message: 'not registered' },
        });
        const [url, init] = fetchMock.mock.calls[0]!;
        expect(url).toBe('https://exp.host/--/api/v2/push/getReceipts');
        expect(JSON.parse(String(init?.body))).toEqual({ ids: ['a', 'b', 'c'] });
    });

    it('asks for at most 1000 ids per request', async () => {
        const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json({ data: {} }));
        vi.stubGlobal('fetch', fetchMock);

        await fetchExpoReceipts(Array.from({ length: 1500 }, (_, i) => `t${i}`), undefined);

        expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).ids.length)).toEqual([1000, 500]);
    });

    it('throws when it could not ask, so the sweep keeps the tickets', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => json({}, 503)));
        await expect(fetchExpoReceipts(['a'], undefined)).rejects.toThrow('503');
    });
});
