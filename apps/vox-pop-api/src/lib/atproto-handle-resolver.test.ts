import { describe, it, expect, vi } from 'vitest';
import { resolveHandleToDid } from './atproto-handle-resolver.js';

/**
 * Handle → DID by the protocol's own two methods (DNS TXT over DoH, and the
 * HTTPS `.well-known/atproto-did`), with no AppView in the path.
 */

const DID = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz';
const OTHER = 'did:web:other.example.com';

/** A DoH JSON answer carrying the given TXT strings, quoted the way DoH returns them. */
function doh(...txt: string[]): Response {
    return Response.json({ Status: 0, Answer: txt.map((t) => ({ type: 16, data: `"${t}"` })) });
}

/** A fetch that answers DoH queries with `dns` and well-known requests with `https`. */
function fakeFetch(dns: () => Response | Promise<Response>, https: () => Response | Promise<Response>) {
    return vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://cloudflare-dns.com/dns-query')) return dns();
        if (url.endsWith('/.well-known/atproto-did')) return https();
        throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;
}

const notFound = () => new Response('', { status: 404 });

describe('resolveHandleToDid', () => {
    it('resolves by DNS TXT record', async () => {
        const fetchImpl = fakeFetch(() => doh(`did=${DID}`), notFound);
        expect(await resolveHandleToDid('alice.example.com', fetchImpl)).toBe(DID);
    });

    it('asks for the TXT record at _atproto.<handle>', async () => {
        const fetchImpl = fakeFetch(() => doh(`did=${DID}`), notFound);
        await resolveHandleToDid('alice.example.com', fetchImpl);
        expect(fetchImpl).toHaveBeenCalledWith(
            'https://cloudflare-dns.com/dns-query?name=_atproto.alice.example.com&type=TXT',
            expect.anything(),
        );
    });

    it('resolves by the HTTPS well-known file, without following redirects', async () => {
        const fetchImpl = fakeFetch(() => Response.json({ Status: 3 }), () => new Response(`${DID}\n`));
        expect(await resolveHandleToDid('alice.example.com', fetchImpl)).toBe(DID);
        expect(fetchImpl).toHaveBeenCalledWith(
            'https://alice.example.com/.well-known/atproto-did',
            expect.objectContaining({ redirect: 'manual' }),
        );
    });

    it('joins a TXT string DoH split into chunks', async () => {
        const fetchImpl = fakeFetch(
            () => Response.json({ Status: 0, Answer: [{ type: 16, data: `"did=did:plc:" "ewvi7nxzyoun6zhxrhs64oiz"` }] }),
            notFound,
        );
        expect(await resolveHandleToDid('alice.example.com', fetchImpl)).toBe(DID);
    });

    it('answers when one method throws and the other works', async () => {
        const fetchImpl = fakeFetch(
            () => {
                throw new Error('network down');
            },
            () => new Response(DID),
        );
        expect(await resolveHandleToDid('alice.example.com', fetchImpl)).toBe(DID);
    });

    it('agrees when both methods name the same DID', async () => {
        const fetchImpl = fakeFetch(() => doh(`did=${DID}`), () => new Response(DID));
        expect(await resolveHandleToDid('alice.example.com', fetchImpl)).toBe(DID);
    });

    it('returns null when the two methods disagree', async () => {
        const fetchImpl = fakeFetch(() => doh(`did=${DID}`), () => new Response(OTHER));
        expect(await resolveHandleToDid('alice.example.com', fetchImpl)).toBeNull();
    });

    it('rejects more than one did= TXT record', async () => {
        const fetchImpl = fakeFetch(() => doh(`did=${DID}`, `did=${OTHER}`), notFound);
        expect(await resolveHandleToDid('alice.example.com', fetchImpl)).toBeNull();
    });

    it('ignores TXT records that are not did=', async () => {
        const fetchImpl = fakeFetch(() => doh('v=spf1 -all', `did=${DID}`), notFound);
        expect(await resolveHandleToDid('alice.example.com', fetchImpl)).toBe(DID);
    });

    it('rejects a well-known body that is not a DID', async () => {
        const fetchImpl = fakeFetch(() => Response.json({ Status: 3 }), () => new Response('<html>hi</html>'));
        expect(await resolveHandleToDid('alice.example.com', fetchImpl)).toBeNull();
    });

    it('returns null when neither method answers', async () => {
        const fetchImpl = fakeFetch(() => Response.json({ Status: 3 }), notFound);
        expect(await resolveHandleToDid('nobody.example.com', fetchImpl)).toBeNull();
    });
});
