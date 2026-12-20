import { z } from 'zod';
import { logger } from './logger.js';
import {
    listStaleGraphEntries,
    upsertAtprotoProfiles,
    upsertAtprotoRelationships,
} from './ports/bindings.js';

/**
 * Unauthenticated Bluesky public AppView reader for the People follow graph
 * (`specs/future/replier-atproto-identity.md` § 3.4).
 *
 *   - `app.bsky.graph.getRelationships` (max 30 `others` per call)
 *   - `app.bsky.actor.getProfiles` (max 25 `actors` per call)
 *
 * Every fetch uses `redirect: 'manual'` and a 5s timeout, matching
 * `atproto-profile-import.ts`. Follower/following counts are deliberately NOT
 * parsed or stored.
 */

const APPVIEW = 'https://public.api.bsky.app';
const TIMEOUT_MS = 5_000;
const AVATAR_HOST = 'cdn.bsky.app';
const RELATIONSHIP_BATCH_SIZE = 30;
const PROFILE_BATCH_SIZE = 25;

const RelationshipEntrySchema = z.object({
    did: z.string(),
    following: z.string().optional(),
    followedBy: z.string().optional(),
});

const GetRelationshipsResponseSchema = z.object({
    relationships: z.array(RelationshipEntrySchema),
});

const ProfileEntrySchema = z.object({
    did: z.string(),
    displayName: z.string().optional(),
    description: z.string().optional(),
    avatar: z.string().optional(),
});

const GetProfilesResponseSchema = z.object({
    profiles: z.array(ProfileEntrySchema),
});

function chunks<T>(items: readonly T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
        out.push(items.slice(i, i + size));
    }
    return out;
}

function safeAvatarUrl(raw: string | undefined): string | undefined {
    if (!raw) return undefined;
    try {
        const url = new URL(raw);
        if (url.protocol === 'https:' && url.hostname === AVATAR_HOST) return url.toString();
    } catch {
        // Invalid URL — omit.
    }
    return undefined;
}

export async function fetchAtprotoRelationships(
    actorDid: string,
    targetDids: readonly string[],
    fetchImpl: typeof fetch = fetch,
): Promise<{ targetDid: string; followsYou: boolean; youFollow: boolean }[]> {
    const unique = [...new Set(targetDids.filter((d) => d && d !== actorDid))];
    if (!actorDid || unique.length === 0) return [];

    const results: { targetDid: string; followsYou: boolean; youFollow: boolean }[] = [];
    for (const batch of chunks(unique, RELATIONSHIP_BATCH_SIZE)) {
        const params = new URLSearchParams({ actor: actorDid });
        for (const other of batch) params.append('others', other);

        const res = await fetchImpl(
            `${APPVIEW}/xrpc/app.bsky.graph.getRelationships?${params.toString()}`,
            {
                headers: { Accept: 'application/json' },
                redirect: 'manual',
                signal: AbortSignal.timeout(TIMEOUT_MS),
            },
        );
        if (!res.ok) {
            logger.warn(
                { status: res.status, actorDid, count: batch.length },
                '[atproto-graph] getRelationships failed',
            );
            continue;
        }
        const parsed = GetRelationshipsResponseSchema.safeParse(await res.json().catch(() => null));
        if (!parsed.success) continue;

        const expected = new Set(batch);
        for (const rel of parsed.data.relationships) {
            if (!expected.has(rel.did)) continue;
            results.push({
                targetDid: rel.did,
                youFollow: Boolean(rel.following),
                followsYou: Boolean(rel.followedBy),
            });
        }
    }
    return results;
}

export async function fetchAtprotoProfiles(
    dids: readonly string[],
    fetchImpl: typeof fetch = fetch,
): Promise<{ did: string; displayName?: string; avatarUrl?: string; bio?: string }[]> {
    const unique = [...new Set(dids.filter(Boolean))];
    if (unique.length === 0) return [];

    const results: { did: string; displayName?: string; avatarUrl?: string; bio?: string }[] = [];
    for (const batch of chunks(unique, PROFILE_BATCH_SIZE)) {
        const params = new URLSearchParams();
        for (const did of batch) params.append('actors', did);

        const res = await fetchImpl(
            `${APPVIEW}/xrpc/app.bsky.actor.getProfiles?${params.toString()}`,
            {
                headers: { Accept: 'application/json' },
                redirect: 'manual',
                signal: AbortSignal.timeout(TIMEOUT_MS),
            },
        );
        if (!res.ok) {
            logger.warn(
                { status: res.status, count: batch.length },
                '[atproto-graph] getProfiles failed',
            );
            continue;
        }
        const parsed = GetProfilesResponseSchema.safeParse(await res.json().catch(() => null));
        if (!parsed.success) continue;

        const expected = new Set(batch);
        for (const p of parsed.data.profiles) {
            if (!expected.has(p.did)) continue;
            const displayName = p.displayName?.trim() || undefined;
            const bio = p.description?.trim() || undefined;
            const avatarUrl = safeAvatarUrl(p.avatar);
            results.push({
                did: p.did,
                ...(displayName ? { displayName } : {}),
                ...(avatarUrl ? { avatarUrl } : {}),
                ...(bio ? { bio } : {}),
            });
        }
    }
    return results;
}

/**
 * Best-effort background refresh of missing/stale graph entries. Safe to pass
 * directly to `runAfterResponse`.
 */
export async function refreshAtprotoGraph(
    actorDid: string | null,
    staleRelationshipDids: readonly string[],
    staleProfileDids: readonly string[],
    fetchImpl: typeof fetch = fetch,
): Promise<void> {
    try {
        const tasks: Promise<void>[] = [];
        if (actorDid && staleRelationshipDids.length > 0) {
            tasks.push(
                fetchAtprotoRelationships(actorDid, staleRelationshipDids, fetchImpl).then(
                    (entries) => upsertAtprotoRelationships(actorDid, entries),
                ),
            );
        }
        if (staleProfileDids.length > 0) {
            tasks.push(
                fetchAtprotoProfiles(staleProfileDids, fetchImpl).then((entries) =>
                    upsertAtprotoProfiles(entries),
                ),
            );
        }
        await Promise.all(tasks);
    } catch (err) {
        logger.warn({ err, actorDid }, '[atproto-graph] background refresh failed');
    }
}

/** Hourly cron pass: refresh rows read in the last 7 days and older than 24h. */
export async function runAtprotoGraphRefreshSweep(
    fetchImpl: typeof fetch = fetch,
): Promise<{ actorsRefreshed: number; relationshipsRefreshed: number; profilesRefreshed: number }> {
    const { relationshipsByActor, profileDids } = await listStaleGraphEntries();
    let relationshipsRefreshed = 0;

    for (const [actorDid, targetDids] of relationshipsByActor) {
        const entries = await fetchAtprotoRelationships(actorDid, targetDids, fetchImpl);
        await upsertAtprotoRelationships(actorDid, entries);
        relationshipsRefreshed += entries.length;
    }

    let profilesRefreshed = 0;
    if (profileDids.length > 0) {
        const entries = await fetchAtprotoProfiles(profileDids, fetchImpl);
        await upsertAtprotoProfiles(entries);
        profilesRefreshed = entries.length;
    }

    return {
        actorsRefreshed: relationshipsByActor.size,
        relationshipsRefreshed,
        profilesRefreshed,
    };
}
