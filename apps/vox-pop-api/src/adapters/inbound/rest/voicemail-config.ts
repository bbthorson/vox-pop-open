import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { callAntiphonyJson } from '../../../lib/antiphony-client.js';
import type { AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import {
    getVoicemailRouting,
    setDefaultPrompt,
    setPromptExtension,
    ExtensionTakenError,
    TooManyExtensionsError,
    EXTENSION_PATTERN,
} from '../../outbound/firebase/voicemail-routing.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';

/**
 * Voicemail routing config, mounted at `/api/v1/users/me/voicemail` (Stream 4
 * F7 C). The owner's half of the contract `system-voicemail.ts` reads back to
 * an inbound channel.
 *
 *   GET  /            — the viewer's routing: default prompt + extension map.
 *   PUT  /default     — { promptId: string | null } — where an un-targeted
 *                       voicemail lands. null reverts to the newest-prompt
 *                       fallback.
 *   PUT  /extension   — { promptId, extension: string | null } — give a prompt
 *                       a keypad code, or clear it.
 *
 * There is no settings UI for this yet (it's the "eventually configurable in
 * the web service" half of the F7 C decision). The API ships now because
 * without it the routing has exactly one reachable state — the newest-prompt
 * fallback — and "send this voicemail to *that* prompt", the entire point of
 * the feature, is unreachable and untestable. A future settings screen and the
 * Android app are both clients of these three routes.
 *
 * **Every write verifies the viewer authored the prompt**, via Antiphony's own
 * `viewer.isAuthor` on the post. Without that, an owner could point their
 * extension at a stranger's prompt and quietly funnel their callers' voicemail
 * into someone else's inbox.
 */

const app = new Hono();

/**
 * Confirm the viewer owns `promptId` AND that it's a prompt (a thread root),
 * not a reply. Both halves matter: an extension addressing a *reply* would
 * produce a reply-to-a-reply from a stranger, which Antiphony's participant
 * gating would then reject at record time — a failure the caller would only
 * discover after speaking their whole message.
 */
async function assertOwnedPrompt(
    c: Context,
    promptId: string,
    uid: string,
): Promise<{ ok: true } | { ok: false; status: 400 | 403 | 404; message: string }> {
    const res = await callAntiphonyJson<AntiphonyPostView>(
        c,
        'GET',
        `/api/v1/posts/${encodeURIComponent(promptId)}`,
        { actingActor: uid },
    );
    if (!res.ok || !res.data) {
        return { ok: false, status: 404, message: 'Prompt not found' };
    }
    if (res.data.viewer?.isAuthor !== true) {
        return { ok: false, status: 403, message: 'You can only route voicemail to your own prompts' };
    }
    if (res.data.kind !== 'prompt') {
        return { ok: false, status: 400, message: 'Voicemail can only be routed to a prompt, not a reply' };
    }
    return { ok: true };
}

app.get('/', requireAuth(), rateLimit(RATE_LIMITS.read), async (c) => {
    const uid = c.get('viewerUid')!;
    const routing = await getVoicemailRouting(uid);
    return c.json({
        success: true as const,
        data: { defaultPromptId: routing.defaultPromptId ?? null, extensions: routing.extensions },
    });
});

app.put('/default', requireAuth(), rateLimit(RATE_LIMITS.write), async (c) => {
    const uid = c.get('viewerUid')!;

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = z.object({ promptId: z.string().min(1).max(128).nullable() }).safeParse(body);
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
    }
    const { promptId } = parsed.data;

    if (promptId) {
        const owned = await assertOwnedPrompt(c, promptId, uid);
        if (!owned.ok) return c.json(errorEnvelope(c, owned.message), owned.status);
    }

    await setDefaultPrompt(uid, promptId);
    return c.json({ success: true as const, data: { defaultPromptId: promptId } });
});

app.put('/extension', requireAuth(), rateLimit(RATE_LIMITS.write), async (c) => {
    const uid = c.get('viewerUid')!;

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = z
        .object({
            promptId: z.string().min(1).max(128),
            extension: z.string().regex(EXTENSION_PATTERN, 'extension must be 1–6 digits').nullable(),
        })
        .safeParse(body);
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
    }
    const { promptId, extension } = parsed.data;

    const owned = await assertOwnedPrompt(c, promptId, uid);
    if (!owned.ok) return c.json(errorEnvelope(c, owned.message), owned.status);

    try {
        await setPromptExtension(uid, promptId, extension);
    } catch (err) {
        if (err instanceof ExtensionTakenError) {
            return c.json(errorEnvelope(c, err.message), 409);
        }
        if (err instanceof TooManyExtensionsError) {
            return c.json(errorEnvelope(c, err.message), 400);
        }
        throw err;
    }

    return c.json({ success: true as const, data: { promptId, extension } });
});

export { app as voicemailConfigRoute };
