import { z } from 'zod';

/**
 * Resolve an AT Protocol handle to a DID the way the protocol defines it, not
 * through one company's AppView.
 *
 * https://atproto.com/specs/handle#handle-resolution names two methods, and a
 * handle may use either:
 *
 *   - **DNS:** a TXT record at `_atproto.<handle>` holding `did=<did>`.
 *   - **HTTPS:** `https://<handle>/.well-known/atproto-did`, whose body is the DID.
 *
 * Workers have no DNS socket, so the TXT lookup goes over DNS-over-HTTPS. This
 * replaced a call to `public.api.bsky.app`'s `resolveHandle`, which worked for
 * most accounts but made inviting someone depend on Bluesky's AppView being up
 * and having indexed them.
 *
 * Both lookups run at once. The spec gives DNS precedence, so a DNS answer wins
 * when both answer; if they name different DIDs the handle is misconfigured and
 * nothing is returned, rather than guessing which one the person meant.
 *
 * This resolves a handle someone typed (an org invite) and is not a sign-in:
 * the OAuth flow does its own bidirectional check, in `@bbthorson/atproto-cf-auth`.
 */

const DOH_ENDPOINT = 'https://cloudflare-dns.com/dns-query';
const TIMEOUT_MS = 5_000;
/** A DID per the syntax spec, bounded the way `system-atproto-signin.ts` bounds it. */
const DID_RE = /^did:[a-z0-9]+:[a-zA-Z0-9._:%-]{1,2048}$/;

const DohAnswerSchema = z.object({
    Status: z.number(),
    Answer: z.array(z.object({ type: z.number(), data: z.string() })).optional(),
});

/** DNS record type 16 is TXT. */
const TXT = 16;

async function resolveViaDns(handle: string, fetchImpl: typeof fetch): Promise<string | null> {
    const url = `${DOH_ENDPOINT}?name=${encodeURIComponent(`_atproto.${handle}`)}&type=TXT`;
    const res = await fetchImpl(url, {
        headers: { Accept: 'application/dns-json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const parsed = DohAnswerSchema.safeParse(await res.json());
    if (!parsed.success || parsed.data.Status !== 0) return null;
    // DoH JSON wraps each TXT string in quotes, and splits long ones into
    // several quoted chunks; join them before reading.
    const dids = (parsed.data.Answer ?? [])
        .filter((a) => a.type === TXT)
        .map((a) => a.data.replace(/"\s*"/g, '').replace(/^"|"$/g, ''))
        .filter((txt) => txt.startsWith('did='))
        .map((txt) => txt.slice('did='.length).trim());
    // More than one `did=` record is a misconfiguration the spec says to reject.
    if (dids.length !== 1 || !DID_RE.test(dids[0])) return null;
    return dids[0];
}

async function resolveViaHttps(handle: string, fetchImpl: typeof fetch): Promise<string | null> {
    const res = await fetchImpl(`https://${handle}/.well-known/atproto-did`, {
        // A redirect would let a handle point the lookup at a host it doesn't
        // own; the spec doesn't follow them. `manual`, not `error`: workerd
        // throws on `error` (see the `no-fetch-redirect-error` ESLint rule).
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.text()).trim();
    return DID_RE.test(body) ? body : null;
}

/** Swallows a lookup's failure: a handle needs only one method to answer. */
async function settle(lookup: Promise<string | null>): Promise<string | null> {
    try {
        return await lookup;
    } catch {
        return null;
    }
}

/**
 * The DID a handle names, or `null` when neither method answers or they
 * disagree. `handle` must already be a syntactically valid, lowercased handle.
 */
export async function resolveHandleToDid(
    handle: string,
    fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
    const [dns, https] = await Promise.all([
        settle(resolveViaDns(handle, fetchImpl)),
        settle(resolveViaHttps(handle, fetchImpl)),
    ]);
    if (dns && https && dns !== https) return null;
    return dns ?? https;
}
