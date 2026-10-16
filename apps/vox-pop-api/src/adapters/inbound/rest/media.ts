import { OpenAPIHono, z } from '@hono/zod-openapi';
import { buildContentDisposition } from 'shared/utils';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { verifyMediaToken } from '../../../lib/media-token.js';
import { loadOwnedThreadContext } from '../../../lib/reply-ownership.js';
import { buildRenditionDownloadUrl } from '../../../lib/audio-rendition.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import type { ErrorCode } from '../../../lib/error-codes.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { errorResponse, errorExample, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { logger } from '../../../lib/logger.js';

/**
 * `GET /api/v1/media/{token}` — stream a reply's mp3 under a real filename.
 *
 * The byte half of the creator download. `GET /replies/{postId}/download`
 * authorizes, resolves, and mints a capability token; this fetches the rendition
 * and serves it as an attachment named `show-prompt-replier.mp3`.
 *
 * ## Why the BFF moves the bytes rather than redirecting to them
 *
 * Because the filename is ours. It is composed from a prompt title and a replier
 * handle — Vox Pop app data — so composing it is on this side of the seam, and
 * `Content-Disposition` is the only place a browser or a download manager will
 * read it from. The old `apps/audio-rendition` service set that header from a
 * `filename` query parameter; Antiphony's audio route, which now serves the
 * rendition, deliberately sets none, because it writes to R2 and serves no
 * browser (its commit `65dd657` dropped `buildContentDisposition` on adoption).
 *
 * The alternative was to teach Antiphony's route a `filename` parameter. That
 * re-imports a header-injection boundary into a public anonymous route the
 * migration had just removed it from, to carry a value only Vox Pop can compose.
 * Rejected on both counts.
 *
 * ## Why the credential is in the URL
 *
 * Neither client can fetch these bytes with a bearer: web builds an `<a href>`,
 * and mobile hands the URL to Android's system download manager, which runs in
 * another process with no access to the session. See `lib/media-token.ts` for
 * the token's shape and why sharing the session signing ring does not make the
 * two credentials interchangeable.
 *
 * A valid token is not the whole gate. This route **re-runs the author-tier
 * ownership check** with the token's `uid`, so a leaked URL stops working the
 * moment that creator loses access to the thread — not merely when the token
 * expires.
 *
 * ## Costs, and what they buy
 *
 * One Antiphony post read (two when the target is a reply, which is always) to
 * re-resolve the source and re-check ownership, then one upstream fetch that
 * this service proxies. That is more work than the redirect it replaces. It is
 * fine: a creator downloading their own reply is not a hot path, and the
 * alternative designs all cost either a header-injection boundary or a source
 * URL embedded in a URL-borne token — where it would be readable by anyone who
 * sees the link, and would outlive the token's own TTL.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const TokenParamSchema = z.object({
    token: z.string().min(1).openapi({
        param: { name: 'token', in: 'path' },
        description:
            'The capability token in a download URL (an export item\'s `download.url`, or the single-reply download). ' +
            'Scoped to one reply, valid for five minutes. Not a session token and not interchangeable with one.',
    }),
});

const streamRoute = createAppRoute({
    method: 'get',
    path: '/{token}',
    tags: ['Replies'],
    operationId: 'streamReplyDownload',
    summary: "Stream a reply's mp3 as a named attachment",
    description:
        'Serves the mp3 rendition of one reply with `Content-Disposition: attachment; filename="show-prompt-replier.mp3"`. ' +
        'The URL is what `GET /replies/{postId}/download` returns; it is meant to be navigated to or handed to an OS ' +
        'download manager, not fetched programmatically.\n\n' +
        '**Authorized by the path token, not by a bearer** — an `<a href>` cannot carry one and neither can a system ' +
        'download manager. The token names a single reply and the creator it was minted for, expires in five minutes, ' +
        "and this route re-checks that creator's ownership of the thread before serving a byte.\n\n" +
        'Every failure — malformed, expired, or forged token; a reply that no longer resolves; an ownership check that ' +
        'no longer passes — is one indistinguishable `404`, so a probing client learns nothing about which check it ' +
        'failed or whether a given reply exists. `Range` is not supported: these are voicemail-length files, and a ' +
        'restart from zero is cheaper than the code to resume one (RFC 9110 permits ignoring the header).',
    // No `requireAuth()`: the token IS the credential. `security: []` opts out of
    // the document-wide bearer requirement, which is otherwise the default so a
    // *forgotten* annotation reads as "needs auth" rather than "public".
    middleware: [rateLimit(RATE_LIMITS.read)] as const,
    security: [],
    // In the public spec: the export manifest's download links point here.
    'x-voxpop-public': true,
    'x-voxpop-public-description':
        "Download one reply's mp3. This is the URL in an export item's `download.url`; fetch it as is, with no " +
        'Authorization header. The response is the audio as an attachment, with the filename in ' +
        '`Content-Disposition`.\n\n' +
        'The link is the credential. It names a single reply, expires five minutes after it was issued, and stops ' +
        'working early if you lose access to that reply. Every failure, including an expired link, is the same ' +
        '`404`; request the export page again for a fresh link. `Range` requests are not supported.',
    'x-voxpop-error-codes': ['not_found'],
    request: { params: TokenParamSchema },
    responses: {
        200: {
            description: 'The mp3 bytes, as a named attachment.',
            content: { 'audio/mpeg': { schema: { type: 'string', format: 'binary' } } },
        },
        404: errorResponse('No such download — invalid, expired, or no longer authorized', {
            example: errorExample('not_found', 'This download link is no longer valid'),
        }),
    },
});

app.openapi(streamRoute, async (c) => {
    const { token } = c.req.valid('param');

    // One error shape for every failure below. Deliberately 404 rather than 401
    // or 403: this route has no way to prompt for a better credential, so the
    // only thing a specific status would do is tell a prober which of "the
    // token is bad", "the reply is gone", and "you don't own it" applied.
    const notFound = () =>
        c.json(errorEnvelope(c, 'This download link is no longer valid', { code: 'not_found' satisfies ErrorCode }), 404);

    const claims = await verifyMediaToken(token);
    if (!claims) {
        logger.warn('[media] rejected a download token');
        return notFound();
    }

    // Re-resolve rather than trusting the token to carry a source URL. Two
    // reasons: a signed storage URL inside a URL-borne token would be readable
    // by anyone who saw the link and would outlive the token's TTL, and running
    // the ownership gate again means revoked access takes effect immediately
    // instead of at expiry.
    const ctx = await loadOwnedThreadContext(c, claims.postId, claims.uid);
    if (!ctx.ok) {
        logger.warn({ postId: claims.postId, status: ctx.status }, '[media] token no longer resolves to an owned reply');
        return notFound();
    }

    const sourceUrl = ctx.target.embed?.url;
    if (!sourceUrl) return notFound();

    const renditionUrl = buildRenditionDownloadUrl(sourceUrl);
    if (!renditionUrl) {
        // The resolve route probes before minting a token, so reaching here means
        // either the flag was set then and is not now, or this is a legacy
        // signed-GCS source that Antiphony will not serve. There is no second
        // provider to try since `apps/audio-rendition` was deleted.
        logger.error({ postId: claims.postId }, '[media] no rendition available for this source');
        return notFound();
    }

    let upstream: Response;
    try {
        upstream = await fetch(renditionUrl);
    } catch (err) {
        logger.error({ err, postId: claims.postId }, '[media] rendition fetch failed');
        return notFound();
    }

    if (!upstream.ok || !upstream.body) {
        // Near-unreachable: the resolve route HEAD-probed this exact URL moments
        // ago and renditions are content-addressed and immutable. Logged at error
        // because if it does happen it means the probe and the fetch disagree,
        // which is worth knowing about.
        logger.error(
            { status: upstream.status, postId: claims.postId },
            '[media] rendition probe succeeded but the fetch did not',
        );
        return notFound();
    }

    // Headers are set, never copied. The upstream's `Content-Disposition` (the
    // old service sets one; Antiphony sets none) must not win over ours, and its
    // `Cache-Control: immutable` is wrong for a response addressed by a
    // short-lived credential.
    c.header('Content-Type', 'audio/mpeg');
    // The filename rides on the token (signed, so it cannot be tampered with)
    // rather than being recomposed here — recomposing would cost the two profile
    // reads the resolve route already paid for, to arrive at the same string.
    c.header('Content-Disposition', buildContentDisposition(claims.filename));
    c.header('X-Content-Type-Options', 'nosniff');
    // The bytes are immutable but the URL is a credential, so nothing shared may
    // hold them: a proxy cache keyed on this path would serve them after the
    // token expired.
    c.header('Cache-Control', 'private, no-store');
    // Passed through when the upstream offers it, purely so Android's download
    // notification can show a progress bar instead of a spinner.
    const length = upstream.headers.get('content-length');
    if (length) c.header('Content-Length', length);

    return c.body(upstream.body, 200);
});

export { app as mediaRoute };
