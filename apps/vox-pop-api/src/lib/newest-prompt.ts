import type { Context } from 'hono';
import { listAntiphonyPosts } from './antiphony-client.js';
import type { AntiphonyPostView } from './antiphony-post-view.js';

/**
 * The newest prompt `uid` recorded that callers may be sent to, or null.
 *
 * Asks for a page rather than one post: the newest may be a private prompt,
 * which `listAntiphonyPosts` leaves out, and a page of one would then come back
 * empty for a creator who has plenty of ordinary prompts.
 */
export async function newestPrompt(c: Context, uid: string): Promise<AntiphonyPostView | null> {
    const page = await listAntiphonyPosts(c, { kind: 'prompt', limit: 25 }, { actingActor: uid });
    return page.ok ? (page.data?.items[0] ?? null) : null;
}
