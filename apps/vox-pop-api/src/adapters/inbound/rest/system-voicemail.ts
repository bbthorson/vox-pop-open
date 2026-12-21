import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { listAntiphonyPosts } from '../../../lib/antiphony-client.js';
import { getPostById } from '../../../lib/antiphony-remote-posts.js';
import { postIdFromUri, type AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import {
    getOrgPromptOwnerships,
    getVoicemailRouting,
    organizationService,
} from '../../../lib/ports/bindings.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';

/**
 * `GET /api/v1/system/voicemail/routing?uid=<uid>` — everything an inbound
 * channel needs to answer a call, in one request (Stream 4 F7 C).
 *
 *   { default: Target | null, options: [{ extension, ...Target }] }
 *   Target = { postId, title, audioUrl?, orgName? }
 *
 * **This is the contract, not the IVR.** apps/telephony is the first caller;
 * the planned Android voicemail app is the second, and a future "configure
 * voicemail" screen reads the same shape. So the route answers the channel-
 * agnostic question — *"which of this user's prompts can a caller reach, and
 * which one do they get by default?"* — and leaves every word the caller
 * actually hears to the channel. Nothing in here is Twilio-shaped.
 *
 * ## Resolution
 *
 * `default` is the owner's configured `defaultPromptId`; if that's unset **or
 * no longer resolves** (they deleted the prompt), it falls back to their newest
 * live prompt. The fallback is what lets voicemail work for someone who has
 * never opened a settings screen — which is everyone today, since the config UI
 * doesn't exist yet. `null` means the user has no prompts at all; the channel
 * decides what to say about that.
 *
 * `options` are the owner's `digits → prompt` extension map, hydrated. A
 * mapping whose post has since been deleted is dropped silently rather than
 * failing the call — a stale extension should cost that one menu entry, never
 * the whole voicemail.
 *
 * System-auth: the acting party is a service, and the "user" here is the
 * *recipient*, resolved out-of-band from the dialed number.
 */

/**
 * One prompt a caller can reach. Built here from an Antiphony post rather than
 * parsed from the wire, so it's a plain type — the Zod validation that matters
 * on this path is on the *inbound* post, which the Antiphony client already owns.
 */
interface VoicemailTarget {
    postId: string;
    title: string;
    /** Signed, anonymously-playable Antiphony URL. Absent when the prompt has no audio. */
    audioUrl?: string;
    /** Present when this prompt belongs to an organization, so the IVR can disclose team access. */
    orgName?: string;
}

const app = new Hono();

/**
 * Antiphony's post → the channel-facing target shape. `title` falls back to the
 * post's text: the lexicon's `title` is optional, but a caller has to hear
 * *something* to identify the prompt they're answering.
 */
function toTarget(post: AntiphonyPostView, orgName?: string): VoicemailTarget {
    return {
        postId: postIdFromUri(post.uri),
        title: post.record.title || post.record.text,
        audioUrl: post.embed?.url,
        ...(orgName ? { orgName } : {}),
    };
}

async function fetchPost(c: Context, postId: string, uid: string): Promise<AntiphonyPostView | null> {
    const res = await getPostById(c, postId, { actingActor: uid });
    return res.ok ? (res.data ?? null) : null;
}

// No IP-keyed rateLimit here: server-to-server calls from apps/telephony share
// one Worker egress IP.
app.get('/routing', requireSystemAuth({ callers: ['telephony'] }), async (c) => {
    const parsed = z.object({ uid: z.string().min(1).max(128) }).safeParse({ uid: c.req.query('uid') });
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Missing or invalid uid query param'), 400);
    }
    const { uid } = parsed.data;

    const routing = await getVoicemailRouting(uid);
    const extensionEntries = Object.entries(routing.extensions);

    // One Antiphony read per addressable prompt, all in flight together — the
    // caller is on the phone, so this is latency we pay once, in parallel, not
    // a serial walk of the menu.
    const [configuredDefault, ...optionPosts] = await Promise.all([
        routing.defaultPromptId ? fetchPost(c, routing.defaultPromptId, uid) : Promise.resolve(null),
        ...extensionEntries.map(([, postId]) => fetchPost(c, postId, uid)),
    ]);

    let defaultPost = configuredDefault;

    if (!defaultPost) {
        if (routing.defaultPromptId) {
            // Configured, but gone. Don't strand the caller on a dead pointer —
            // fall through to the newest prompt, same as if it were never set.
            logger.warn(
                { uid, defaultPromptId: routing.defaultPromptId, requestId: c.get('requestId') },
                '[system-voicemail] configured default prompt no longer resolves; falling back to newest',
            );
        }
        const newest = await listAntiphonyPosts(c, { kind: 'prompt', limit: 1 }, { actingActor: uid });
        defaultPost = newest.ok ? (newest.data?.items?.[0] ?? null) : null;
    }

    const allPostIds = [
        ...(defaultPost ? [postIdFromUri(defaultPost.uri)] : []),
        ...optionPosts.filter((p): p is AntiphonyPostView => p !== null).map((p) => postIdFromUri(p.uri)),
    ];
    const orgOwnerships = allPostIds.length > 0 ? await getOrgPromptOwnerships(allPostIds) : new Map();
    const orgNames = new Map<string, string>();
    const uniqueOrgIds = [...new Set([...orgOwnerships.values()].map((o) => o.orgId))];
    await Promise.all(
        uniqueOrgIds.map(async (orgId) => {
            const org = await organizationService.getOrganization(orgId);
            if (org?.record.name) orgNames.set(orgId, org.record.name);
        }),
    );
    const orgNameFor = (post: AntiphonyPostView): string | undefined => {
        const ownership = orgOwnerships.get(postIdFromUri(post.uri));
        return ownership ? orgNames.get(ownership.orgId) : undefined;
    };

    const defaultTarget = defaultPost ? toTarget(defaultPost, orgNameFor(defaultPost)) : null;

    const options = extensionEntries
        .map(([extension], i) => {
            const post = optionPosts[i];
            return post ? { extension, ...toTarget(post, orgNameFor(post)) } : null;
        })
        .filter((o): o is { extension: string } & VoicemailTarget => o !== null);

    return c.json({ success: true as const, data: { default: defaultTarget, options } }, 200);
});

export { app as systemVoicemailRoute };
