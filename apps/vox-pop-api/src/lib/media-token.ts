import { SignJWT, jwtVerify, decodeProtectedHeader } from 'jose';
import type { Context } from 'hono';
import { SESSION_JWT_ALG } from '@vox-pop/shared';
import { activeSigningKey, verificationKeyForKid } from './auth/session-jwt.js';

/**
 * **Media capability tokens** — the credential on `GET /api/v1/media/{token}`.
 *
 * ## Why a URL-borne credential exists at all
 *
 * `GET /replies/{postId}/download` resolves a download and hands back a URL.
 * That indirection is not decoration: neither client can fetch the bytes with a
 * bearer.
 *
 *  - **web** builds an `<a href>`, and an anchor cannot carry an `Authorization`
 *    header.
 *  - **mobile** hands the URL to Android's system download manager via
 *    `Linking.openURL`, so the fetch happens in a different process entirely —
 *    one with no access to the app's session. That is the whole reason the OS
 *    saves the file to shared Downloads instead of the app sandbox, which is
 *    what makes the download useful.
 *
 * So the URL has to self-authenticate. It always has: it used to point at
 * `apps/audio-rendition`, which authorized nothing and relied on the source
 * being an opaque signed storage URL. This replaces that with an explicit,
 * scoped, short-lived capability — a strictly narrower grant than the thing it
 * replaces, not a new hole.
 *
 * ## Why it is a JWT on the session ring
 *
 * `exp` enforcement, `iss`/`aud` separation, and `kid`-based rotation all come
 * free, and `jose` is already a dependency. It signs with the *session* signing
 * ring ({@link activeSigningKey}) so there is one secret to rotate rather than
 * two.
 *
 * **Sharing the key does not make the two credentials interchangeable**, and
 * that is the property worth checking rather than assuming:
 *
 *  - A media token presented as a session is rejected because `verifySessionJwt`
 *    pins `iss` to `SESSION_JWT_ISSUER` and this mints {@link MEDIA_TOKEN_ISSUER}.
 *  - A session presented as a media token is rejected here for the mirror-image
 *    reason, and again on `aud`: {@link MEDIA_TOKEN_AUDIENCE} is deliberately
 *    **not** a member of `SESSION_AUDIENCES`, so it can never be minted by
 *    `mintSessionJwt` and never be accepted by the session verifier.
 *
 * Two independent claims separate them in both directions. Adding this audience
 * to the `SESSION_AUDIENCES` table would collapse that — `verifySessionJwt`
 * accepts every audience in it — so it must stay out.
 *
 * ## The scope is one reply
 *
 * A token names a single `postId` and the `uid` it was minted for, and it lives
 * for {@link MEDIA_TOKEN_TTL_SECONDS}. It carries no source URL and no
 * credential: the media route re-resolves the audio from Antiphony and re-runs
 * the author-tier ownership check with the token's `uid`. So a leaked token
 * grants one creator's own reply, for a few minutes, and stops working the
 * moment they lose access to it — rather than being a bearer of "some audio".
 */

/**
 * `iss` for media tokens. Distinct from `SESSION_JWT_ISSUER` (`https://voxpop.audio`)
 * by a path segment, which is what makes the two families non-interchangeable at
 * both verifiers.
 *
 * An identifier, not an endpoint — it is never fetched, and it deliberately does
 * not track the BFF's hostname. Same reasoning as the session issuer.
 */
export const MEDIA_TOKEN_ISSUER = 'https://voxpop.audio/media';

/**
 * `aud` for media tokens. **Must never be added to `SESSION_AUDIENCES`** — see
 * the module header; `verifySessionJwt` accepts every audience in that table.
 */
export const MEDIA_TOKEN_AUDIENCE = 'vox-pop-media';

/**
 * How long a resolved download URL stays fetchable.
 *
 * Long enough to survive the gap between the resolve response and the click that
 * follows it — which on mobile includes handing off to the system download
 * manager, and on web a user who resolves and then walks away from the panel for
 * a moment. Short enough that a URL leaked through a screenshot, a shared
 * screen, or a proxy log is dead by the time anyone reads it.
 *
 * Five minutes is not a soak-tested number; it is the smallest value that
 * comfortably covers the click. If real downloads start failing at the tail,
 * raise it — the ownership re-check on the byte path means the TTL is the second
 * line of defence, not the only one.
 */
export const MEDIA_TOKEN_TTL_SECONDS = 300;

/**
 * Which bytes the media route streams.
 *
 * `mp3` is Antiphony's rendition of the source. `original` is the stored blob
 * itself, for when no rendition could be had at resolve time. It still goes
 * through the media route rather than straight to the browser, because the
 * stored blob carries no `Content-Disposition` and is on another origin. A
 * browser handed it directly ignores `download` and navigates to the audio
 * instead of saving it (`docs/ux-audit-2026-07.md` R11).
 */
export type MediaTokenFormat = 'mp3' | 'original';

/** What a verified media token establishes. */
export interface MediaTokenClaims {
    /** The reply the token is scoped to. */
    postId: string;
    /** The creator it was minted for. Re-checked against thread-root ownership. */
    uid: string;
    /** The name the download lands under. Signed, so it cannot be tampered with. */
    filename: string;
    /** Which bytes to stream. Signed like the rest, so a client cannot switch it. */
    format: MediaTokenFormat;
}

/**
 * Mint a capability token for one reply's download.
 *
 * The caller has already run the author-tier gate; this records *who* passed it
 * and *for what*, so the byte route can run the same check again without a
 * second credential from the client.
 */
export async function mintMediaToken(claims: MediaTokenClaims): Promise<string> {
    const { kid, privateKey } = await activeSigningKey();
    const issuedAt = Math.floor(Date.now() / 1000);

    return new SignJWT({ uid: claims.uid, filename: claims.filename, format: claims.format })
        .setProtectedHeader({ alg: SESSION_JWT_ALG, kid, typ: 'JWT' })
        // `sub` is the post, not the user: the token's subject is the thing it
        // grants access to. The user it was minted for rides as `uid`, the same
        // name the rest of this service uses for an actor.
        .setSubject(claims.postId)
        .setIssuer(MEDIA_TOKEN_ISSUER)
        .setAudience(MEDIA_TOKEN_AUDIENCE)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + MEDIA_TOKEN_TTL_SECONDS)
        .sign(privateKey);
}

/**
 * Verify a media token, or return null.
 *
 * Null for every failure — bad signature, unknown `kid`, wrong issuer or
 * audience, expired, missing claims. The caller turns that into one
 * indistinguishable 404, so a probing client learns nothing about *which* check
 * it failed, or whether the reply it named exists.
 */
export async function verifyMediaToken(token: string): Promise<MediaTokenClaims | null> {
    let kid: string | undefined;
    try {
        ({ kid } = decodeProtectedHeader(token));
    } catch {
        return null;
    }

    const key = await verificationKeyForKid(kid);
    if (!key) return null;

    try {
        const { payload } = await jwtVerify(token, key, {
            issuer: MEDIA_TOKEN_ISSUER,
            audience: MEDIA_TOKEN_AUDIENCE,
            algorithms: [SESSION_JWT_ALG],
        });

        // Every claim checked before use. `jwtVerify` guarantees the signature
        // and the registered claims; it says nothing about our own.
        const { sub, uid, filename, format } = payload;
        if (typeof sub !== 'string' || !sub) return null;
        if (typeof uid !== 'string' || !uid) return null;
        if (typeof filename !== 'string' || !filename) return null;
        // Absent means `mp3`: every token minted before `format` existed was an
        // mp3 token, and one can still be in flight across the deploy (they
        // live five minutes). Any other value is a token this code did not
        // mint.
        if (format !== undefined && format !== 'mp3' && format !== 'original') return null;

        return { postId: sub, uid, filename, format: format ?? 'mp3' };
    } catch {
        return null;
    }
}

/**
 * The absolute URL a client should fetch a minted token's bytes from.
 *
 * ## Derived from the request, not from configuration
 *
 * The origin comes from the request this BFF is currently answering, which makes
 * the result reachable *by construction*: the client got here somehow, so a URL
 * built from the same origin is a URL that client can reach. An env var would be
 * a second copy of that fact, and the failure mode of it drifting is a download
 * button that resolves fine and then 404s — for a value nothing else needs. It
 * also means local dev and the emulator work with no configuration.
 *
 * Both consumers call `/replies/{postId}/download` straight from the client
 * (browser `authenticatedApi`, mobile `apiClient`), never through an RSC-side
 * proxy, so the origin observed here is the one the client itself used.
 *
 * `X-Forwarded-Proto` is honoured because Cloud Run terminates TLS and forwards
 * plain HTTP; without it every production URL would come out `http://` and be
 * upgraded or blocked.
 *
 * The `Host` header is client-controlled, which is worth naming and dismissing:
 * an attacker who forges it only changes the URL in *their own* authenticated
 * response, alongside a token minted for their own uid. There is no third party
 * to redirect and no privilege to gain — and the response is uncacheable, so it
 * cannot be planted for someone else.
 */
export function mediaDownloadUrl(c: Context, token: string): string {
    const requested = new URL(c.req.url);
    const forwardedProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim();
    const scheme = forwardedProto || requested.protocol.replace(/:$/, '');
    return `${scheme}://${requested.host}/api/v1/media/${encodeURIComponent(token)}`;
}
