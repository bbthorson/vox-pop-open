import type { AdminUserDetail, AdminUserSummary } from 'shared/api-codecs';
import { maskPhoneNumber } from 'shared/utils/phone-mask';
import { AntiphonyPostViewSchema, postIdFromUri } from './antiphony-post-view.js';
import { callAntiphonyJson } from './antiphony-client.js';
import { logger } from './logger.js';
import {
    connectorConfigService,
    getAdminUser,
    getVoicemailRouting,
    hasSipEnrichment,
    listAdminUserOrgs,
    screeningService,
    type AdminUserRow,
} from './ports/bindings.js';

/**
 * The console's composed support view (`specs/admin-dashboard.md` § 6.2): one
 * BFF call fanning out to what already exists.
 *
 * **Each section degrades on its own.** Every source is read inside `section()`,
 * which turns a failure into `null` — "unavailable" — rather than failing the
 * page. That is the `users-channels.ts` posture: an Antiphony outage costs the
 * prompts section and nothing else, because the account and its settings are
 * exactly what an operator is looking at during that outage.
 *
 * Read-only throughout. Nothing here writes, and nothing asserts the user as an
 * acting actor for anything but a read.
 */

/** Prompts shown on the detail view. A lookup, not an archive. */
const PROMPT_LIMIT = 10;

function iso(value: Date | string | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** The masked, list-shaped projection of one `users` row. */
export function toAdminUserSummary(row: AdminUserRow): AdminUserSummary {
    return {
        uid: row.uid,
        handle: row.handle || null,
        displayName: row.display_name || null,
        maskedPhone: maskPhoneNumber(row.phone_number) || null,
        blueskyHandle: row.bluesky_handle || null,
        did: row.bluesky_did || null,
        tier: row.tier,
        status: row.status,
        createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
    };
}

async function section<T>(name: string, uid: string, read: () => Promise<T>): Promise<T | null> {
    try {
        return await read();
    } catch (err) {
        logger.warn({ err, uid, section: name }, '[admin/user-detail] section unavailable');
        return null;
    }
}

async function readTelephony(uid: string): Promise<AdminUserDetail['telephony']> {
    const [config, hasSip, routing] = await Promise.all([
        connectorConfigService.getConfig(uid, 'telephony'),
        hasSipEnrichment(uid),
        getVoicemailRouting(uid),
    ]);
    return {
        connectorState: config?.status.state ?? null,
        connectorDetail: config?.status.detail ?? null,
        enabled: config ? config.enabled : null,
        hasSip,
        defaultPromptId: routing.defaultPromptId ?? null,
        extensionCount: Object.keys(routing.extensions).length,
    };
}

/**
 * The creator's prompts, from Antiphony, as the creator sees them (§ 6.5).
 *
 * The service token lets the BFF assert any of our uids as the acting actor,
 * which is why § 6.5 says no admin route may assert a caller-supplied one
 * unchecked. This only runs after `getAdminUser` found a `users` row for the
 * uid, so the actor asserted is always one of ours. Failures throw, so
 * `section()` reports the block unavailable instead of rendering "no prompts".
 */
async function readPrompts(uid: string): Promise<AdminUserDetail['prompts']> {
    const res = await callAntiphonyJson<{ items?: unknown[] }>(
        null,
        'GET',
        `/api/v1/posts?kind=prompt&limit=${PROMPT_LIMIT}`,
        { actingActor: uid },
    );
    if (!res.ok) throw new Error(`Antiphony answered ${res.status}`);

    const prompts: NonNullable<AdminUserDetail['prompts']> = [];
    for (const raw of res.data?.items ?? []) {
        const parsed = AntiphonyPostViewSchema.safeParse(raw);
        if (!parsed.success) continue;
        const post = parsed.data;
        prompts.push({
            postId: postIdFromUri(post.uri),
            title: post.record.title ?? null,
            text: post.record.text,
            createdAt: iso(post.record.createdAt),
            transcribe: post.embed?.processing?.transcribe ?? null,
        });
    }
    return prompts;
}

/** Null when there is no account with that uid. */
export async function buildAdminUserDetail(uid: string): Promise<AdminUserDetail | null> {
    const row = await getAdminUser(uid);
    if (!row) return null;

    const [orgs, telephony, screeningRuleCount, prompts] = await Promise.all([
        section('orgs', uid, async () =>
            (await listAdminUserOrgs(uid)).map((m) => ({
                orgId: m.org_id,
                name: m.name,
                slug: m.slug,
                role: m.role,
                joinedAt: iso(m.joined_at) ?? '',
            })),
        ),
        section('telephony', uid, () => readTelephony(uid)),
        section('screening', uid, async () => (await screeningService.listRules(uid)).length),
        section('prompts', uid, () => readPrompts(uid)),
    ]);

    return {
        identity: {
            ...toAdminUserSummary(row),
            email: row.email || null,
            tierSource: row.tier_source,
            tierGrantedAt: iso(row.tier_granted_at),
            tierGrantedBy: row.tier_granted_by,
            lastSeenAt: iso(row.last_seen_at),
        },
        orgs,
        telephony,
        screeningRuleCount,
        prompts,
    };
}
