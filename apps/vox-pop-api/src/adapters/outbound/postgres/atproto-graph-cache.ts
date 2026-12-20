import { z } from 'zod';
import type { AtprotoCachedProfile, AtprotoRelationship } from 'shared/types/views';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate } from '../../../lib/sql-rows.js';

/**
 * Postgres cache for public AT Protocol follow relationships and profile
 * snippets (`specs/future/replier-atproto-identity.md` § 3.4).
 *
 * People reads only from here and never waits on the AppView. Rows older than
 * 24 hours (or missing) are queued for refresh via `runAfterResponse`, and the
 * hourly cron refreshes rows read within the last 7 days.
 */

const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
const ACTIVE_WINDOW_INTERVAL_DAYS = 7;

const RelationshipRowSchema = z.object({
    target_did: z.string(),
    follows_actor: z.boolean(),
    actor_follows: z.boolean(),
    fetched_at: sqlDate,
});

const ProfileRowSchema = z.object({
    did: z.string(),
    display_name: z.string().nullable(),
    avatar_url: z.string().nullable(),
    bio: z.string().nullable(),
    fetched_at: sqlDate,
});

const StaleRelRowSchema = z.object({
    actor_did: z.string(),
    target_did: z.string(),
});

const StaleProfileRowSchema = z.object({
    did: z.string(),
});

export interface GraphCacheReadResult {
    relationships: Map<string, AtprotoRelationship>;
    profiles: Map<string, AtprotoCachedProfile>;
    staleRelationshipDids: string[];
    staleProfileDids: string[];
}

export async function readAtprotoGraphCache(
    actorDid: string | null,
    targetDids: readonly string[],
): Promise<GraphCacheReadResult> {
    const uniqueDids = [...new Set(targetDids.filter(Boolean))];
    const relationships = new Map<string, AtprotoRelationship>();
    const profiles = new Map<string, AtprotoCachedProfile>();
    if (uniqueDids.length === 0) {
        return { relationships, profiles, staleRelationshipDids: [], staleProfileDids: [] };
    }

    const sql = getSql();
    const cutoffMs = Date.now() - STALE_AFTER_MS;

    const [profileRows, relRows] = await Promise.all([
        sql`
            SELECT did, display_name, avatar_url, bio, fetched_at
            FROM atproto_profiles_cache
            WHERE did = ANY(${uniqueDids}::text[])
        `.then((rows) => parseRows(ProfileRowSchema, rows)),
        actorDid
            ? sql`
                  SELECT target_did, follows_actor, actor_follows, fetched_at
                  FROM atproto_relationships
                  WHERE actor_did = ${actorDid}
                    AND target_did = ANY(${uniqueDids}::text[])
              `.then((rows) => parseRows(RelationshipRowSchema, rows))
            : Promise.resolve([]),
    ]);

    const hitProfileDids: string[] = [];
    const staleProfileSet = new Set<string>(uniqueDids);
    for (const row of profileRows) {
        hitProfileDids.push(row.did);
        const profile: AtprotoCachedProfile = {
            ...(row.display_name ? { displayName: row.display_name } : {}),
            ...(row.avatar_url ? { avatarUrl: row.avatar_url } : {}),
            ...(row.bio ? { bio: row.bio } : {}),
        };
        profiles.set(row.did, profile);
        if (row.fetched_at.getTime() >= cutoffMs) {
            staleProfileSet.delete(row.did);
        }
    }

    const hitRelDids: string[] = [];
    const staleRelSet = new Set<string>(actorDid ? uniqueDids : []);
    for (const row of relRows) {
        hitRelDids.push(row.target_did);
        relationships.set(row.target_did, {
            followsYou: row.follows_actor,
            youFollow: row.actor_follows,
        });
        if (row.fetched_at.getTime() >= cutoffMs) {
            staleRelSet.delete(row.target_did);
        }
    }

    // Touch `last_read_at` best-effort so the hourly cron prioritizes active rosters.
    await Promise.all([
        hitProfileDids.length > 0
            ? sql`
                  UPDATE atproto_profiles_cache
                  SET last_read_at = now()
                  WHERE did = ANY(${hitProfileDids}::text[])
              `.catch(() => undefined)
            : Promise.resolve(),
        actorDid && hitRelDids.length > 0
            ? sql`
                  UPDATE atproto_relationships
                  SET last_read_at = now()
                  WHERE actor_did = ${actorDid}
                    AND target_did = ANY(${hitRelDids}::text[])
              `.catch(() => undefined)
            : Promise.resolve(),
    ]);

    return {
        relationships,
        profiles,
        staleRelationshipDids: [...staleRelSet],
        staleProfileDids: [...staleProfileSet],
    };
}

export async function upsertAtprotoRelationships(
    actorDid: string,
    entries: readonly { targetDid: string; followsYou: boolean; youFollow: boolean }[],
): Promise<void> {
    if (!actorDid || entries.length === 0) return;
    const sql = getSql();
    for (const entry of entries) {
        await sql`
            INSERT INTO atproto_relationships (
                actor_did, target_did, follows_actor, actor_follows, fetched_at, last_read_at
            )
            VALUES (
                ${actorDid}, ${entry.targetDid}, ${entry.followsYou}, ${entry.youFollow}, now(), now()
            )
            ON CONFLICT (actor_did, target_did) DO UPDATE
                SET follows_actor = EXCLUDED.follows_actor,
                    actor_follows = EXCLUDED.actor_follows,
                    fetched_at    = now()
        `;
    }
}

export async function upsertAtprotoProfiles(
    entries: readonly { did: string; displayName?: string; avatarUrl?: string; bio?: string }[],
): Promise<void> {
    if (entries.length === 0) return;
    const sql = getSql();
    for (const entry of entries) {
        await sql`
            INSERT INTO atproto_profiles_cache (
                did, display_name, avatar_url, bio, fetched_at, last_read_at
            )
            VALUES (
                ${entry.did},
                ${entry.displayName ?? null},
                ${entry.avatarUrl ?? null},
                ${entry.bio ?? null},
                now(),
                now()
            )
            ON CONFLICT (did) DO UPDATE
                SET display_name = EXCLUDED.display_name,
                    avatar_url   = EXCLUDED.avatar_url,
                    bio          = EXCLUDED.bio,
                    fetched_at   = now()
        `;
    }
}

export interface StaleGraphEntries {
    relationshipsByActor: Map<string, string[]>;
    profileDids: string[];
}

export async function listStaleGraphEntries(limit = 200): Promise<StaleGraphEntries> {
    const sql = getSql();
    const [relRows, profileRows] = await Promise.all([
        sql`
            SELECT actor_did, target_did
            FROM atproto_relationships
            WHERE last_read_at > now() - make_interval(days => ${ACTIVE_WINDOW_INTERVAL_DAYS})
              AND fetched_at < now() - interval '24 hours'
            ORDER BY fetched_at ASC
            LIMIT ${limit}
        `.then((rows) => parseRows(StaleRelRowSchema, rows)),
        sql`
            SELECT did
            FROM atproto_profiles_cache
            WHERE last_read_at > now() - make_interval(days => ${ACTIVE_WINDOW_INTERVAL_DAYS})
              AND fetched_at < now() - interval '24 hours'
            ORDER BY fetched_at ASC
            LIMIT ${limit}
        `.then((rows) => parseRows(StaleProfileRowSchema, rows)),
    ]);

    const relationshipsByActor = new Map<string, string[]>();
    for (const row of relRows) {
        const list = relationshipsByActor.get(row.actor_did);
        if (list) list.push(row.target_did);
        else relationshipsByActor.set(row.actor_did, [row.target_did]);
    }

    return {
        relationshipsByActor,
        profileDids: profileRows.map((r) => r.did),
    };
}
