import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { protectedRoute } from '@vox-pop/web-api/protectedRoute';
import { RATE_LIMITS } from '@vox-pop/web-api/rate-limit';
import { publishPromptToAtproto, AtprotoNoSessionError } from '@/lib/atproto/publisher';
import logger from '@vox-pop/web-api/logger';

export const dynamic = 'force-dynamic';

const BodySchema = z.object({
    promptId: z.string().min(1),
});

const CORE_API_TIMEOUT_MS = 5_000;

/**
 * POST /api/v1/atproto/publish-prompt
 *
 * Authenticated. Publishes the given prompt to the viewer's AT
 * Protocol PDS at the `com.voxpop.audio.prompt` lexicon. Returns the
 * resulting `at://` URI.
 *
 * Stays on apps/web (not core-api) because it needs the DPoP-bound
 * AT Proto session, which is held by the `@atproto/oauth-client-node`
 * agent on this side. core-api is intentionally ignorant of AT Proto
 * sessions — they're a hosted-product concern.
 *
 * Flow:
 *   1. Verify viewer (protectedRoute).
 *   2. Forward the viewer's bearer to core-api to read their full
 *      profile (`/users/me`) and the prompt by id
 *      (`/prompts/{promptId}`). Core-api enforces ownership on the
 *      prompt fetch — non-owners + non-live prompts 404 there, so we
 *      naturally inherit that gate.
 *   3. If the viewer has no `bluesky.did`, return 409 (not connected).
 *   4. Call the publisher. Returns the `at://` URI on success.
 *
 * Failure modes:
 *   - 401 — not authenticated.
 *   - 404 — prompt not found (forwarded from core-api).
 *   - 409 — viewer has no linked AT Protocol identity.
 *   - 409 — viewer's stored session is missing/invalid (re-auth needed).
 *   - 502 — PDS rejected the putRecord (PDS down, lexicon validation
 *     failure, etc.). The local prompt is unaffected; caller surfaces
 *     a non-blocking warning.
 */
export const POST = protectedRoute(async (req: NextRequest, { uid }) => {
    const body = await req.json().catch(() => null);
    const validation = BodySchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json(
            { status: 'error', message: 'Invalid request body', issues: validation.error.issues },
            { status: 400 },
        );
    }
    const { promptId } = validation.data;

    const bearer = req.headers.get('authorization');
    if (!bearer) {
        // protectedRoute already verified the viewer; this is belt-and-
        // suspenders so the typed `bearer` below is non-null.
        return NextResponse.json({ status: 'error', message: 'Missing bearer' }, { status: 401 });
    }

    const coreBase = process.env.CORE_API_BASE_URL;
    if (!coreBase) {
        logger.error({ uid }, '[atproto-publish] CORE_API_BASE_URL missing');
        return NextResponse.json({ status: 'error', message: 'Server misconfigured' }, { status: 500 });
    }
    const coreApi = coreBase.replace(/\/$/, '');

    // 1. Load the viewer's profile + the prompt in parallel. Both
    //    speak the standard envelope — fail-fast on any non-200 since
    //    the publish flow only makes sense when both succeed.
    //
    //    Wrap the fetch + JSON parse in try/catch so transport
    //    failures (DNS, timeout, connection reset) and malformed
    //    bodies surface as structured 502s rather than crashing
    //    the route handler with an unhandled exception (default
    //    Next.js behavior would be a generic 500).
    const headers = { Authorization: bearer };
    let meRes: Response;
    let promptRes: Response;
    try {
        [meRes, promptRes] = await Promise.all([
            fetch(`${coreApi}/api/v1/users/me`, {
                method: 'GET',
                headers,
                signal: AbortSignal.timeout(CORE_API_TIMEOUT_MS),
            }),
            fetch(`${coreApi}/api/v1/prompts/${encodeURIComponent(promptId)}`, {
                method: 'GET',
                headers,
                signal: AbortSignal.timeout(CORE_API_TIMEOUT_MS),
            }),
        ]);
    } catch (err) {
        logger.error(
            { err: err instanceof Error ? err.message : String(err), uid, promptId },
            '[atproto-publish] core-api fetch failed (network/timeout)',
        );
        return NextResponse.json(
            { status: 'error', message: 'Failed to reach prompt service' },
            { status: 502 },
        );
    }

    if (promptRes.status === 404) {
        return NextResponse.json({ status: 'error', message: 'Prompt not found' }, { status: 404 });
    }
    if (!meRes.ok || !promptRes.ok) {
        logger.error(
            { meStatus: meRes.status, promptStatus: promptRes.status, uid, promptId },
            '[atproto-publish] core-api load failed',
        );
        return NextResponse.json({ status: 'error', message: 'Failed to load prompt context' }, { status: 502 });
    }

    let meEnvelope: { success?: boolean; data?: { bluesky?: { did?: string } } };
    let promptEnvelope: { success?: boolean; data?: { record?: unknown } };
    try {
        [meEnvelope, promptEnvelope] = (await Promise.all([
            meRes.json(),
            promptRes.json(),
        ])) as [typeof meEnvelope, typeof promptEnvelope];
    } catch (err) {
        logger.error(
            { err: err instanceof Error ? err.message : String(err), uid, promptId },
            '[atproto-publish] core-api response JSON parse failed',
        );
        return NextResponse.json(
            { status: 'error', message: 'Malformed response from prompt service' },
            { status: 502 },
        );
    }

    const did = meEnvelope?.data?.bluesky?.did;
    if (!did) {
        return NextResponse.json(
            { status: 'error', message: 'No AT Protocol identity linked' },
            { status: 409 },
        );
    }

    const promptView = promptEnvelope?.data;
    // `data` can be `PromptView | PromptViewPublic` (union). Both
    // carry `.record: PromptRecord`. Verify the wrapping exists AND
    // that `.record` is itself a non-null object — `'record' in obj`
    // accepts `record: null` / `undefined`, which would TypeError
    // when the publisher tries to read `prompt.audioUrl`.
    if (!promptView || typeof promptView !== 'object' || !('record' in promptView)) {
        logger.error({ uid, promptId }, '[atproto-publish] malformed prompt envelope');
        return NextResponse.json({ status: 'error', message: 'Failed to load prompt' }, { status: 502 });
    }
    const promptRecord = (promptView as { record: unknown }).record;
    if (!promptRecord || typeof promptRecord !== 'object') {
        logger.error({ uid, promptId }, '[atproto-publish] missing or invalid prompt record');
        return NextResponse.json({ status: 'error', message: 'Failed to load prompt record' }, { status: 502 });
    }

    // 2. Publish. Most errors collapse to 502 (PDS-side problem the
    //    user can't fix); a missing/invalid session is 409 (the user
    //    should re-link AT Proto from settings).
    try {
        const atUri = await publishPromptToAtproto({
            did,
            // `PromptRecord` validation happened on core-api; trust
            // the shape here. Cast at the boundary, not in the
            // publisher signature.
            prompt: promptRecord as Parameters<typeof publishPromptToAtproto>[0]['prompt'],
        });

        // 3. Best-effort persist of the at:// URI back onto the
        //    PromptRecord via core-api. The PDS-side publish is the
        //    authoritative success signal — if this local persist
        //    fails, we still return 200 to the client because the
        //    record exists on their PDS. The field is purely a
        //    cross-reference for future apps/web reads (e.g.
        //    "view on Bluesky" link).
        try {
            const patchRes = await fetch(
                `${coreApi}/api/v1/prompts/${encodeURIComponent(promptId)}/atproto-uri`,
                {
                    method: 'PATCH',
                    headers: { ...headers, 'content-type': 'application/json' },
                    body: JSON.stringify({ atprotoUri: atUri }),
                    signal: AbortSignal.timeout(CORE_API_TIMEOUT_MS),
                },
            );
            if (!patchRes.ok) {
                logger.warn(
                    { uid, promptId, atUri, status: patchRes.status },
                    '[atproto-publish] persist atprotoUri failed (non-fatal)',
                );
            }
        } catch (persistErr) {
            logger.warn(
                {
                    err: persistErr instanceof Error ? persistErr.message : String(persistErr),
                    uid,
                    promptId,
                    atUri,
                },
                '[atproto-publish] persist atprotoUri threw (non-fatal)',
            );
        }

        return NextResponse.json({ status: 'success', atUri });
    } catch (err) {
        if (err instanceof AtprotoNoSessionError) {
            return NextResponse.json(
                { status: 'error', message: 'AT Protocol session expired — please reconnect from Settings' },
                { status: 409 },
            );
        }
        logger.error(
            { err: err instanceof Error ? err.message : String(err), uid, promptId, did },
            '[atproto-publish] publisher failed',
        );
        return NextResponse.json(
            { status: 'error', message: 'Failed to publish to AT Protocol' },
            { status: 502 },
        );
    }
}, { rateLimit: RATE_LIMITS.write });
