import { GoogleAuth } from 'google-auth-library';
import { getAdminDb } from '../src/lib/firebase-admin.js';
import { getSql, isNeonConfigured } from '../src/lib/neon.js';

/**
 * Copy the Wave 4 identity and organization data into Postgres.
 *
 * ```bash
 * npm run backfill:wave4:prod -w @vox-pop/api -- --dry-run   # look, change nothing
 * npm run backfill:wave4:prod -w @vox-pop/api                # do it
 * ```
 *
 * The general rules are `backfill-wave1.ts`'s and unchanged: the connection
 * string comes from Secret Manager rather than the command line, every write is
 * an idempotent upsert keyed the way the adapters key it, nothing is deleted
 * from Firestore, and re-running *after* the cutover would overwrite fresh
 * Postgres rows with stale Firestore ones.
 *
 * ## Where this sits in the sequence, which is different from earlier waves
 *
 *     npm run migrate:prod             # 0004 — the columns and tables
 *     npm run backfill:wave4:prod      # this
 *     npm run migrate:prod             # 0005 — the foreign keys
 *     npm run verify:wave4:prod
 *
 * `0005` adds the eleven foreign keys every earlier migration deferred, and they
 * can only be added once every referenced uid has a row. So the migration runs
 * in two halves around this script rather than before it. `verify-wave4.ts
 * --preflight` reports orphans per column, and should be run between the two.
 *
 * ## `users` is merged from TWO sources, and that is the whole subtlety here
 *
 * Firestore and Firebase Auth disagree, and neither is a superset in the way you
 * would guess:
 *
 *  - There are **13 `users/` documents and 8 Auth records.** Every auth record
 *    has a document; five documents have no auth record. So the document set is
 *    the directory.
 *  - But **the phone number lives on the Auth record**, not reliably on the
 *    document: seven of the eight auth records are phone-provider, while only
 *    four documents carry a `phoneNumber` field.
 *
 * That second point is the one that would silently break things. `phone_number`
 * is what replaces `getUserByPhoneNumber`, so it is how a voicemail resolves to
 * an identity — copying only what Firestore holds would orphan three callers,
 * and the symptom would be a stranger getting a brand-new uid on their next call
 * rather than an error anyone sees. The Auth record wins for `phoneNumber` and
 * `email`; the document wins for everything else.
 *
 * ## What is deliberately dropped
 *
 * Three fields are stored on live documents and appear in no schema and no
 * reader: `isOnboarded`, `rssFeedUrl` and `unreadMessageCount`. They are not
 * copied. Neither is `orgMemberships` — Wave 4 deletes the map outright, because
 * it existed only because Firestore cannot join, and `organization_members` is
 * the source of truth it was a stale copy of.
 *
 * Firebase Auth **custom claims** are not copied either. Exactly one record has
 * any, and its contents are that same `orgMemberships` map. See
 * `adapters/outbound/postgres/user-auth.ts`.
 *
 * ## The badge counters are Wave 1's and are not touched
 *
 * `backfill-wave1.ts` already copied `newReplierCount`, `unreadReplyCount` and
 * `lastSeenAt` into these same rows. The upsert below lists every column it
 * owns explicitly rather than using `EXCLUDED.*`, so re-running this cannot
 * reset a counter that has moved since.
 */

const DRY_RUN = process.argv.includes('--dry-run');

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

function str(value: unknown): string | null {
    return typeof value === 'string' && value.length > 0 ? value : null;
}

function bool(value: unknown): boolean | null {
    return typeof value === 'boolean' ? value : null;
}

function int(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0;
}

interface AuthAccount {
    localId: string;
    phoneNumber?: string;
    email?: string;
}

/**
 * Every Firebase Auth record, keyed by uid — the phone/email source.
 *
 * ## Why this is a raw REST call rather than `getAdminAuth().listUsers()`
 *
 * Because that does not work from a developer machine, and the failure is
 * confusing enough to be worth writing down rather than rediscovering.
 *
 * Identity Toolkit rejects a request authenticated with user-flavoured
 * Application Default Credentials unless it carries an `x-goog-user-project`
 * header naming a billable project. ADC on this machine *does* record one
 * (`quota_project_id` in `application_default_credentials.json`), but
 * `firebase-admin` builds its own `RefreshTokenCredential` and never reads it —
 * so the call goes out attributed to Google's shared gcloud client project and
 * comes back `403 SERVICE_DISABLED` naming a project number nobody recognises.
 * Every other Google API this repo touches from a script — Firestore included —
 * is fine, which is what makes it look like a permissions problem rather than a
 * header problem.
 *
 * `google-auth-library` reads `quota_project_id` — and `GOOGLE_CLOUD_QUOTA_PROJECT`,
 * which the npm script sets so this works against an ADC file that lacks the
 * field — and sends the header. It is
 * already installed as a `firebase-admin` dependency, and it is declared in this
 * workspace's devDependencies rather than relied on transitively, because a
 * hoisted resolution is how a nested-version surprise gets built in.
 *
 * This is a migration script, run by hand, a handful of times — and after the
 * clean break there is no Firebase Auth left to read. It is not worth solving
 * more generally than this.
 */
async function readAuthRecords(
    projectId: string,
): Promise<Map<string, { phone: string | null; email: string | null }>> {
    const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
    const client = await auth.getClient();

    const byUid = new Map<string, { phone: string | null; email: string | null }>();
    let nextPageToken: string | undefined;
    do {
        const url =
            `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:batchGet` +
            `?maxResults=1000${nextPageToken ? `&nextPageToken=${encodeURIComponent(nextPageToken)}` : ''}`;
        const res = await client.request<{ users?: AuthAccount[]; nextPageToken?: string }>({ url });
        for (const u of res.data.users ?? []) {
            byUid.set(u.localId, { phone: u.phoneNumber ?? null, email: u.email ?? null });
        }
        nextPageToken = res.data.nextPageToken;
    } while (nextPageToken);
    return byUid;
}

/** `users/{uid}` + the Auth record → the `users` row's profile columns. */
async function backfillUsers(
    authByUid: Map<string, { phone: string | null; email: string | null }>,
): Promise<Set<string>> {
    const snap = await getAdminDb().collection('users').get();
    const seen = new Set<string>();

    for (const doc of snap.docs) {
        const d = doc.data();
        seen.add(doc.id);
        const auth = authByUid.get(doc.id);

        // Auth wins for the two fields it actually owns. See the header — this
        // is the difference between three callers keeping their identity and
        // three callers getting a fresh uid on their next voicemail.
        const phone = auth?.phone ?? str(d.phoneNumber);
        const email = auth?.email ?? str(d.email);

        const bluesky = (d.bluesky ?? {}) as { handle?: unknown; did?: unknown };
        const stats = (d.stats ?? {}) as Record<string, unknown>;

        tally('users');
        if (DRY_RUN) continue;

        await getSql()`
            INSERT INTO users (
                uid, handle, display_name, bio, avatar_url, website, usage_intent, links,
                email, phone_number, domain, bluesky_handle, bluesky_did,
                show_bluesky_publicly, is_verified, stats_followers, stats_following,
                stats_prompts, tier, tier_source, tier_granted_at, tier_granted_by,
                status, deactivated_at, created_at, updated_at
            ) VALUES (
                ${doc.id},
                -- '' rather than NULL when absent: the unonboarded marker the
                -- dashboard layout keys on. Every live document has the field.
                ${typeof d.handle === 'string' ? d.handle : ''},
                ${str(d.displayName)}, ${str(d.bio)}, ${str(d.avatarUrl)}, ${str(d.website)},
                ${str(d.usageIntent)},
                ${Array.isArray(d.links) ? JSON.stringify(d.links) : null}::jsonb,
                ${email}, ${phone}, ${str(d.domain)},
                ${str(bluesky.handle)}, ${str(bluesky.did)},
                ${bool(d.showBlueskyPublicly)}, ${bool(d.isVerified)},
                ${int(stats.followers)}, ${int(stats.following)}, ${int(stats.prompts)},
                ${typeof d.tier === 'string' ? d.tier : 'free'},
                ${str(d.tierSource)}, ${toDate(d.tierGrantedAt)}, ${str(d.tierGrantedBy)},
                ${typeof d.status === 'string' ? d.status : 'active'},
                ${toDate(d.deactivatedAt)},
                ${toDate(d.createdAt) ?? new Date()}, ${toDate(d.updatedAt) ?? new Date()}
            )
            ON CONFLICT (uid) DO UPDATE SET
                handle                = EXCLUDED.handle,
                display_name          = EXCLUDED.display_name,
                bio                   = EXCLUDED.bio,
                avatar_url            = EXCLUDED.avatar_url,
                website               = EXCLUDED.website,
                usage_intent          = EXCLUDED.usage_intent,
                links                 = EXCLUDED.links,
                email                 = EXCLUDED.email,
                phone_number          = EXCLUDED.phone_number,
                domain                = EXCLUDED.domain,
                bluesky_handle        = EXCLUDED.bluesky_handle,
                bluesky_did           = EXCLUDED.bluesky_did,
                show_bluesky_publicly = EXCLUDED.show_bluesky_publicly,
                is_verified           = EXCLUDED.is_verified,
                stats_followers       = EXCLUDED.stats_followers,
                stats_following       = EXCLUDED.stats_following,
                stats_prompts         = EXCLUDED.stats_prompts,
                tier                  = EXCLUDED.tier,
                tier_source           = EXCLUDED.tier_source,
                tier_granted_at       = EXCLUDED.tier_granted_at,
                tier_granted_by       = EXCLUDED.tier_granted_by,
                status                = EXCLUDED.status,
                deactivated_at        = EXCLUDED.deactivated_at,
                created_at            = EXCLUDED.created_at
                -- new_replier_count, unread_reply_count and last_seen_at are
                -- Wave 1's and are deliberately absent from this SET list: they
                -- may have moved since that backfill ran, and a re-run of this
                -- must not resurrect an old badge count.
        `;
    }

    // An Auth record with no document is a user the read path could never
    // hydrate — it reads back as a missing profile. Five documents have no auth
    // record, which is fine; the reverse would be a row we are about to make
    // unreachable, so it is reported rather than silently skipped.
    for (const uid of authByUid.keys()) {
        if (!seen.has(uid)) {
            console.error(`  ORPHAN AUTH RECORD ${uid} — no users/ document; not copied`);
            tally('users:auth-only-skipped');
        }
    }

    return seen;
}

/** `handles/{handle}` → `handles`. */
async function backfillHandles(knownUids: Set<string>): Promise<void> {
    const snap = await getAdminDb().collection('handles').get();
    for (const doc of snap.docs) {
        const uid = str(doc.data()?.uid);
        if (!uid) {
            console.error(`  SKIPPED handles/${doc.id} — no uid`);
            tally('handles:skipped');
            continue;
        }
        // `'system'` is an organization reservation, not a person, which is why
        // this table has no foreign key. Anything else that is not a known uid
        // is a dangling reservation worth naming out loud.
        if (uid !== 'system' && !knownUids.has(uid)) {
            console.error(`  WARN handles/${doc.id} → ${uid}, which has no users/ document`);
        }

        tally('handles');
        if (DRY_RUN) continue;
        await getSql()`
            INSERT INTO handles (handle, uid, org_id, created_at)
            VALUES (${doc.id}, ${uid}, ${str(doc.data()?.orgId)},
                    ${toDate(doc.data()?.createdAt) ?? new Date()})
            ON CONFLICT (handle) DO UPDATE
                SET uid = EXCLUDED.uid, org_id = EXCLUDED.org_id
        `;
    }
}

/** `organizations/{orgId}` plus its two subcollections. */
async function backfillOrganizations(): Promise<void> {
    const snap = await getAdminDb().collection('organizations').get();

    for (const doc of snap.docs) {
        const d = doc.data();
        tally('organizations');
        if (!DRY_RUN) {
            await getSql()`
                INSERT INTO organizations (
                    id, name, slug, avatar_url, website_url, description, owner_id, domain,
                    domain_verified, domain_verification_token, billing_email, tier,
                    stripe_customer_id, subscription_status, created_at
                ) VALUES (
                    ${doc.id}, ${d.name}, ${d.slug}, ${str(d.avatarUrl)}, ${str(d.websiteUrl)},
                    ${str(d.description)}, ${d.ownerId}, ${str(d.domain)},
                    ${d.domainVerified === true}, ${str(d.domainVerificationToken)},
                    ${str(d.billingEmail)}, ${typeof d.tier === 'string' ? d.tier : 'free'},
                    ${str(d.stripeCustomerId)}, ${str(d.subscriptionStatus)},
                    ${toDate(d.createdAt) ?? new Date()}
                )
                ON CONFLICT (id) DO UPDATE SET
                    name = EXCLUDED.name, slug = EXCLUDED.slug,
                    avatar_url = EXCLUDED.avatar_url, website_url = EXCLUDED.website_url,
                    description = EXCLUDED.description, owner_id = EXCLUDED.owner_id,
                    domain = EXCLUDED.domain, domain_verified = EXCLUDED.domain_verified,
                    domain_verification_token = EXCLUDED.domain_verification_token,
                    billing_email = EXCLUDED.billing_email, tier = EXCLUDED.tier,
                    stripe_customer_id = EXCLUDED.stripe_customer_id,
                    subscription_status = EXCLUDED.subscription_status,
                    created_at = EXCLUDED.created_at
            `;
        }

        // Members. The org id comes from the document PATH, not the `orgId`
        // field in the body — path segments are structural, body fields are
        // client-writable. That defense is retained here for the last time; in
        // Postgres `org_id` is the primary key's first column and there is no
        // second copy to disagree with.
        const members = await doc.ref.collection('members').get();
        for (const m of members.docs) {
            tally('organization_members');
            if (DRY_RUN) continue;
            await getSql()`
                INSERT INTO organization_members (org_id, uid, role, joined_at, invited_by)
                VALUES (${doc.id}, ${m.id}, ${m.data().role},
                        ${toDate(m.data().joinedAt) ?? new Date()}, ${str(m.data().invitedBy)})
                ON CONFLICT (org_id, uid) DO UPDATE
                    SET role = EXCLUDED.role, invited_by = EXCLUDED.invited_by
            `;
        }

        const invites = await doc.ref.collection('invites').get();
        for (const i of invites.docs) {
            const inv = i.data();
            tally('organization_invites');
            if (DRY_RUN) continue;
            await getSql()`
                INSERT INTO organization_invites
                    (id, org_id, email, role, invited_by, status, created_at, expires_at)
                VALUES (${i.id}, ${doc.id}, ${inv.email}, ${inv.role}, ${inv.invitedBy},
                        ${typeof inv.status === 'string' ? inv.status : 'pending'},
                        ${toDate(inv.createdAt) ?? new Date()},
                        ${toDate(inv.expiresAt) ?? new Date()})
                ON CONFLICT (id) DO UPDATE
                    SET email = EXCLUDED.email, role = EXCLUDED.role,
                        status = EXCLUDED.status, expires_at = EXCLUDED.expires_at
            `;
        }
    }
}

async function main(): Promise<void> {
    if (!isNeonConfigured()) {
        console.error('DATABASE_URL is not set or is not a postgres:// URI. Nothing to back fill into.');
        process.exitCode = 1;
        return;
    }

    console.log(DRY_RUN ? '— dry run, nothing will be written —' : 'Backfilling Firestore → Postgres (Wave 4)…');

    const projectId = process.env.GOOGLE_CLOUD_PROJECT;
    if (!projectId) {
        console.error('GOOGLE_CLOUD_PROJECT is not set — needed to read the Auth directory.');
        process.exitCode = 1;
        return;
    }

    const authByUid = await readAuthRecords(projectId);
    console.log(`Read ${authByUid.size} Firebase Auth record(s) for the phone/email merge.\n`);

    const knownUids = await backfillUsers(authByUid);
    await backfillHandles(knownUids);
    await backfillOrganizations();

    console.log(DRY_RUN ? '\nWould write:' : '\nWrote:');
    if (counts.size === 0) console.log('  (nothing — no source documents found)');
    for (const [table, n] of [...counts].sort()) {
        console.log(`  ${table.padEnd(34)} ${n}`);
    }

    console.log(
        '\nNext: `npm run verify:wave4:prod -w @vox-pop/api -- --preflight` to check for\n' +
            'foreign-key orphans, then `npm run migrate:prod` to apply 0005, then\n' +
            '`npm run verify:wave4:prod`.',
    );
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
