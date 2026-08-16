import { getAdminDb } from '../src/lib/firebase-admin.js';
import { getSql, isNeonConfigured } from '../src/lib/neon.js';

/**
 * Copy the seven Wave 1 collections out of Firestore and into Postgres.
 *
 * ```bash
 * npm run backfill:wave1:prod -w @vox-pop/api -- --dry-run   # look, change nothing
 * npm run backfill:wave1:prod -w @vox-pop/api                # do it
 * ```
 *
 * `backfill:wave1:prod` reads `DATABASE_URL` from Secret Manager rather than
 * taking it on the command line — see the same note in `scripts/migrate.ts` for
 * why that is a security property and not a convenience.
 *
 * Run it **after** `npm run migrate` and **before** binding `DATABASE_URL` on
 * Cloud Run. That order matters and is the only ordering constraint in the
 * cutover: binding the secret is what flips `lib/ports/bindings.ts` onto the
 * Postgres adapters, so a service pointed at an un-backfilled database reads
 * empty and — worse — writes into the gap.
 *
 * ## Idempotent, so it can be run twice
 *
 * Every write is an upsert keyed the same way the adapters key it. Re-running
 * after a partial failure is safe and is the intended recovery: there is no
 * resume cursor, because at this data volume finishing the job is cheaper than
 * tracking where it stopped.
 *
 * Note what that means for a **re-run after the cutover**: rows written to
 * Postgres since the switch would be overwritten by whatever Firestore still
 * holds, which is now stale. This is a pre-cutover tool. It refuses nothing —
 * it cannot tell — so that caveat lives here.
 *
 * ## It does not delete anything
 *
 * Firestore keeps every document. That is the rollback: unbind the secret and
 * the Firebase bindings pick up exactly where they left off. Deleting the
 * source is a separate decision for after the soak, and not one a backfill
 * script should be able to make.
 */

const DRY_RUN = process.argv.includes('--dry-run');

/** Tally per table, printed at the end so a silent no-op is visible as one. */
const counts = new Map<string, number>();
function tally(table: string, n = 1): void {
    counts.set(table, (counts.get(table) ?? 0) + n);
}

/** Firestore `Timestamp` | `Date` | undefined → `Date` | null. */
function toDate(value: unknown): Date | null {
    if (value instanceof Date) return value;
    if (value && typeof value === 'object' && 'toDate' in value) {
        const d = (value as { toDate(): Date }).toDate();
        return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
}

/**
 * `users` — badge counters only.
 *
 * Wave 1 owns two columns on this table and Wave 4 owns the rest, so this
 * deliberately copies *only* the counters and `lastSeenAt`. Copying the profile
 * fields now would put data in columns that do not exist yet, and creating those
 * columns early would mean Wave 4 inherits half-migrated rows of unknown
 * provenance — which is worse than an empty table.
 */
async function backfillUsers(): Promise<void> {
    const snap = await getAdminDb().collection('users').get();
    for (const doc of snap.docs) {
        const data = doc.data();
        const newReplier = typeof data.newReplierCount === 'number' ? data.newReplierCount : 0;
        const unread = typeof data.unreadReplyCount === 'number' ? data.unreadReplyCount : 0;
        const lastSeen = toDate(data.lastSeenAt);

        tally('users');
        if (DRY_RUN) continue;
        await getSql()`
            INSERT INTO users (uid, new_replier_count, unread_reply_count, last_seen_at)
            VALUES (${doc.id}, ${newReplier}, ${unread}, ${lastSeen})
            ON CONFLICT (uid) DO UPDATE
                SET new_replier_count  = EXCLUDED.new_replier_count,
                    unread_reply_count = EXCLUDED.unread_reply_count,
                    last_seen_at       = EXCLUDED.last_seen_at,
                    updated_at         = now()
        `;
    }
}

/**
 * Per-user subcollections: FCM tokens, SIP enrichment, screening rules.
 *
 * Walked from the user list rather than by `collectionGroup`, because these are
 * three different paths under one document and one pass over ~13 users is
 * cheaper to read than three group queries.
 *
 * **The SIP path is `enrichment/sip`, not `private_data/sip`.**
 * `specs/future/cloudflare-migration.md` § 5 says the latter and is wrong; the
 * adapter has always read the former. Copying from the path in the plan would
 * have found nothing and reported success.
 */
async function backfillUserSubcollections(): Promise<void> {
    const db = getAdminDb();
    const snap = await db.collection('users').get();

    for (const userDoc of snap.docs) {
        const uid = userDoc.id;

        // --- fcm_tokens: one array field becomes N rows ---
        const fcm = await db.collection('users').doc(uid).collection('private_data').doc('fcm').get();
        const tokens = fcm.exists ? fcm.data()?.tokens : undefined;
        if (Array.isArray(tokens)) {
            for (const token of tokens) {
                if (typeof token !== 'string' || token.length === 0) continue;
                tally('fcm_tokens');
                if (DRY_RUN) continue;
                await getSql()`
                    INSERT INTO fcm_tokens (uid, token) VALUES (${uid}, ${token})
                    ON CONFLICT (uid, token) DO NOTHING
                `;
            }
        }

        // --- user_sip ---
        const sip = await db.collection('users').doc(uid).collection('enrichment').doc('sip').get();
        if (sip.exists) {
            const d = sip.data() ?? {};
            // Copied as stored, without validating: the adapter validates on
            // read and treats an unusable enrichment as absent, so a backfill
            // that dropped rows it disliked would be making a different
            // decision than the running code, silently.
            if (typeof d.sipUri === 'string' && typeof d.sipUsername === 'string') {
                tally('user_sip');
                if (!DRY_RUN) {
                    await getSql()`
                        INSERT INTO user_sip (uid, sip_uri, sip_username, sip_secret, provider)
                        VALUES (${uid}, ${d.sipUri}, ${d.sipUsername}, ${d.sipSecret ?? ''}, ${d.provider ?? ''})
                        ON CONFLICT (uid) DO UPDATE
                            SET sip_uri      = EXCLUDED.sip_uri,
                                sip_username = EXCLUDED.sip_username,
                                sip_secret   = EXCLUDED.sip_secret,
                                provider     = EXCLUDED.provider,
                                updated_at   = now()
                    `;
                }
            }
        }

        // --- screening_rules ---
        const rules = await db
            .collection('users')
            .doc(uid)
            .collection('private_data')
            .doc('screening')
            .collection('rules')
            .get();
        for (const rule of rules.docs) {
            const d = rule.data();
            const createdAt = toDate(d.createdAt) ?? new Date();
            tally('screening_rules');
            if (DRY_RUN) continue;
            await getSql()`
                INSERT INTO screening_rules (id, owner_id, e164, label, action, source, expires_at, created_at)
                VALUES (
                    ${rule.id}, ${uid}, ${d.e164 ?? ''}, ${d.label ?? null},
                    ${d.action ?? 'allow'}, ${d.source ?? 'manual'},
                    ${toDate(d.expiresAt)}, ${createdAt}
                )
                ON CONFLICT (id) DO UPDATE
                    SET owner_id   = EXCLUDED.owner_id,
                        e164       = EXCLUDED.e164,
                        label      = EXCLUDED.label,
                        action     = EXCLUDED.action,
                        source     = EXCLUDED.source,
                        expires_at = EXCLUDED.expires_at,
                        created_at = EXCLUDED.created_at
            `;
        }
    }
}

/** `prompt_app_state/{postId}` → one row each. */
async function backfillPromptAppState(): Promise<void> {
    const snap = await getAdminDb().collection('prompt_app_state').get();
    for (const doc of snap.docs) {
        const d = doc.data();
        const replyCount = typeof d.replyCount === 'number' ? d.replyCount : 0;
        // Any unrecognised status is normalised to 'live' on the way in, the
        // same mapping the read path applies — so the column never holds a value
        // this build would not have written itself.
        const status = d.status === 'archived' ? 'archived' : 'live';

        tally('prompt_app_state');
        if (DRY_RUN) continue;
        await getSql()`
            INSERT INTO prompt_app_state (post_id, reply_count, last_reply_at, status)
            VALUES (${doc.id}, ${replyCount}, ${toDate(d.lastReplyAt)}, ${status})
            ON CONFLICT (post_id) DO UPDATE
                SET reply_count   = EXCLUDED.reply_count,
                    last_reply_at = EXCLUDED.last_reply_at,
                    status        = EXCLUDED.status,
                    updated_at    = now()
        `;
    }
}

/**
 * `user_app_state/{uid}.voicemail` → `user_app_state` + `voicemail_extensions`.
 *
 * The one collection that changes shape: the `digits → postId` map becomes rows.
 * A map that violates the new `UNIQUE (uid, post_id)` — one prompt holding two
 * codes, which the old Firestore transaction was supposed to prevent but could
 * not enforce — will fail loudly here rather than being quietly half-copied.
 * That is the right outcome: it means the old data broke an invariant, and a
 * human should look before it becomes a constraint.
 */
async function backfillVoicemailRouting(): Promise<void> {
    const snap = await getAdminDb().collection('user_app_state').get();
    for (const doc of snap.docs) {
        const voicemail = doc.data()?.voicemail as
            | { defaultPromptId?: string; extensions?: Record<string, string> }
            | undefined;
        if (!voicemail) continue;

        tally('user_app_state');
        if (!DRY_RUN) {
            await getSql()`
                INSERT INTO user_app_state (uid, default_prompt_id)
                VALUES (${doc.id}, ${voicemail.defaultPromptId ?? null})
                ON CONFLICT (uid) DO UPDATE
                    SET default_prompt_id = EXCLUDED.default_prompt_id,
                        updated_at        = now()
            `;
        }

        for (const [extension, postId] of Object.entries(voicemail.extensions ?? {})) {
            if (typeof postId !== 'string' || postId.length === 0) continue;
            tally('voicemail_extensions');
            if (DRY_RUN) continue;
            await getSql()`
                INSERT INTO voicemail_extensions (uid, extension, post_id)
                VALUES (${doc.id}, ${extension}, ${postId})
                ON CONFLICT (uid, extension) DO UPDATE
                    SET post_id = EXCLUDED.post_id
            `;
        }
    }
}

/** `connector_configs/{ownerId}/items/{type}` → one row per pair. */
async function backfillConnectorConfigs(): Promise<void> {
    const db = getAdminDb();
    // `listDocuments()`, not `get()`: the owner documents are path-only — they
    // have a subcollection and no fields of their own — so a query returns
    // nothing and `get()` would report zero configs for a project that has them.
    const owners = await db.collection('connector_configs').listDocuments();

    for (const owner of owners) {
        const items = await owner.collection('items').get();
        for (const item of items.docs) {
            const d = item.data();
            const createdAt = toDate(d.createdAt) ?? new Date();
            const updatedAt = toDate(d.updatedAt) ?? createdAt;

            tally('connector_configs');
            if (DRY_RUN) continue;
            await getSql()`
                INSERT INTO connector_configs
                    (owner_id, connector_type, settings, secret_ref, enabled, status, created_at, updated_at)
                VALUES (
                    ${owner.id},
                    ${item.id},
                    ${JSON.stringify(d.settings ?? {})}::jsonb,
                    ${d.secretRef ?? null},
                    ${d.enabled === true},
                    ${JSON.stringify(normaliseStatus(d.status))}::jsonb,
                    ${createdAt},
                    ${updatedAt}
                )
                ON CONFLICT (owner_id, connector_type) DO UPDATE
                    SET settings   = EXCLUDED.settings,
                        secret_ref = EXCLUDED.secret_ref,
                        enabled    = EXCLUDED.enabled,
                        status     = EXCLUDED.status,
                        created_at = EXCLUDED.created_at,
                        updated_at = EXCLUDED.updated_at
            `;
        }
    }
}

/**
 * `status` is a jsonb column, and its `updatedAt` is a Firestore `Timestamp` in
 * the stored document — which `JSON.stringify` would render as
 * `{"_seconds":…,"_nanoseconds":…}`, a shape `TimestampSchema` accepts by luck
 * rather than by design and that reads terribly in the database. Convert it to
 * an ISO string on the way in.
 */
function normaliseStatus(status: unknown): Record<string, unknown> {
    if (!status || typeof status !== 'object') return { state: 'unconfigured' };
    const s = { ...(status as Record<string, unknown>) };
    const updatedAt = toDate(s.updatedAt);
    if (updatedAt) s.updatedAt = updatedAt.toISOString();
    return s;
}

async function main(): Promise<void> {
    if (!isNeonConfigured()) {
        console.error('DATABASE_URL is not set or is not a postgres:// URI. Nothing to back fill into.');
        process.exitCode = 1;
        return;
    }

    console.log(DRY_RUN ? '— dry run, nothing will be written —' : 'Backfilling Firestore → Postgres…');

    await backfillUsers();
    await backfillUserSubcollections();
    await backfillPromptAppState();
    await backfillVoicemailRouting();
    await backfillConnectorConfigs();

    console.log(DRY_RUN ? '\nWould write:' : '\nWrote:');
    if (counts.size === 0) {
        console.log('  (nothing — no source documents found)');
    }
    for (const [table, n] of [...counts].sort()) {
        console.log(`  ${table.padEnd(22)} ${n}`);
    }
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
