import { getSql, closeNeonPool, isNeonConfigured } from '../src/lib/neon.js';
import {
    selectedStore,
    loadUserProfile,
    loadUserProfiles,
    getUserProfileByHandle,
    getLinkedDid,
    listAllHandles,
    resolveHandleOwner,
    findUserByDid,
    ensureUserStub,
    claimHandle,
    purgeOrphanedUser,
    organizationService,
} from '../src/lib/ports/bindings.js';
import { ConflictError } from 'shared/errors';

/**
 * Read Wave 4 back **through the adapters**, and exercise handle reservation end
 * to end.
 *
 * ```bash
 * npm run verify:wave4:prod -w @vox-pop/api -- --preflight   # FK orphans only
 * npm run verify:wave4:prod -w @vox-pop/api
 * ```
 *
 * ## Copied from verify-wave3, not verify-wave2, and the difference matters
 *
 * `verify-wave1` and `verify-wave2` only read, because their tables were
 * backfilled and the question was "can the app serve what was copied". That
 * question applies here too — thirteen users, five handles, one organization —
 * and the reads below answer it.
 *
 * But the thing most worth verifying is the same shape as Wave 3's: **the
 * reservation transaction works against real Neon.** `claimHandle` is an
 * interactive transaction with `SELECT … FOR UPDATE`, and PGlite cannot prove
 * it: PGlite is a single connection, so the lock never blocks and two
 * "concurrent" claims are just sequential. Here it is a real pooled session
 * against a real server.
 *
 * So this creates a throwaway user under a reserved uid, claims a handle,
 * renames it, watches a second uid fail to steal it, and deletes both — leaving
 * nothing behind. It touches no real user's identity.
 *
 * ## The preflight is the gate on migration 0005
 *
 * `0005_wave4_foreign_keys.sql` adds eleven foreign keys to `users(uid)`, and a
 * single orphaned uid turns that migration into a rollback whose error message
 * names a constraint rather than the row that violated it. `--preflight` reports
 * the orphans per column first, and it is the reason the migration runs in two
 * halves around the backfill.
 */

const PROBE_A = '__verify_wave4_probe_a__';
const PROBE_B = '__verify_wave4_probe_b__';
const PROBE_HANDLE = '__vw4probe';
const PROBE_HANDLE_2 = '__vw4probe2';

const PREFLIGHT_ONLY = process.argv.includes('--preflight');

let failures = 0;

function check(label: string, ok: boolean, detail: string): void {
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label.padEnd(34)} ${detail}`);
    if (!ok) failures++;
}

/** Every column 0005 is about to constrain, and whether it can be. */
async function preflight(): Promise<void> {
    const sql = getSql();
    const columns: [string, string][] = [
        ['user_sip', 'uid'],
        ['fcm_tokens', 'uid'],
        ['user_app_state', 'uid'],
        ['voicemail_extensions', 'uid'],
        ['connector_configs', 'owner_id'],
        ['screening_rules', 'owner_id'],
        ['person_enrichments', 'viewer_uid'],
        ['people', 'owner_uid'],
        ['refresh_tokens', 'uid'],
        ['atproto_handoff_codes', 'uid'],
        ['organization_members', 'uid'],
    ];

    console.log('Foreign-key preflight — uids with no `users` row:');
    for (const [table, column] of columns) {
        const rows = (await sql.query(
            `SELECT DISTINCT t.${column} AS uid
             FROM ${table} t LEFT JOIN users u ON u.uid = t.${column}
             WHERE u.uid IS NULL`,
        )) as { uid: string }[];
        check(
            `${table}.${column}`,
            rows.length === 0,
            rows.length === 0
                ? 'no orphans'
                : `${rows.length} orphan(s): ${rows.map((r) => r.uid).join(', ')}`,
        );
    }
}

async function readBack(): Promise<void> {
    const sql = getSql();

    console.log('\nRow counts:');
    for (const table of [
        'users',
        'handles',
        'organizations',
        'organization_members',
        'organization_invites',
    ]) {
        const rows = (await sql.query(`SELECT count(*)::int AS n FROM ${table}`)) as { n: number }[];
        console.log(`  ${table.padEnd(26)} ${rows[0]?.n ?? 0}`);
    }

    console.log('\nReads through the adapters:');

    // --- every user, read back and compared to what is stored ---------------
    //
    // The rule that earned its keep across three waves: assert the read *matches
    // what is stored*, never that it merely returned something. A service method
    // that answers with an empty default makes a null check vacuous.
    const stored = (await sql`
        SELECT uid, handle, display_name, phone_number, bluesky_did, tier, status
        FROM users ORDER BY uid
    `) as {
        uid: string;
        handle: string | null;
        display_name: string | null;
        phone_number: string | null;
        bluesky_did: string | null;
        tier: string;
        status: string;
    }[];

    for (const row of stored) {
        const profile = await loadUserProfile(row.uid);

        if (row.status === 'deactivated') {
            check('deactivated reads as absent', profile === null, `${row.uid}`);
            continue;
        }

        check(
            'loadUserProfile',
            profile !== null &&
                profile.id === row.uid &&
                (profile.handle ?? '') === (row.handle ?? '') &&
                (profile.displayName ?? null) === row.display_name &&
                (profile.phoneNumber ?? null) === row.phone_number &&
                profile.tier === row.tier,
            profile
                ? `${row.uid} handle=${JSON.stringify(profile.handle)} tier=${profile.tier} phone=${profile.phoneNumber ?? '-'}`
                : `${row.uid} read back NULL — the backfill copied a row the adapter cannot serve`,
        );

        // The DID must come off the column, not the view: `showBlueskyPublicly`
        // strips `bluesky` from the projection, and a creator who keeps their
        // link private still authored their posts as that DID.
        if (row.bluesky_did) {
            check('getLinkedDid', (await getLinkedDid(row.uid)) === row.bluesky_did, row.bluesky_did);
            check('findUserByDid', (await findUserByDid(row.bluesky_did)) === row.uid, row.uid);
        }
    }

    // --- the batched read has to agree with the singular one ----------------
    const active = stored.filter((r) => r.status !== 'deactivated').map((r) => r.uid);
    const batch = await loadUserProfiles(active);
    check(
        'loadUserProfiles',
        batch.size === active.length,
        `${batch.size}/${active.length} resolved in one round trip`,
    );

    // --- handles ------------------------------------------------------------
    const handles = await listAllHandles();
    const handleRows = (await sql`SELECT handle, uid FROM handles ORDER BY handle`) as {
        handle: string;
        uid: string;
    }[];
    check(
        'listAllHandles',
        handles.length === handleRows.length,
        `${handles.length} handle(s): ${handles.join(', ')}`,
    );

    for (const { handle, uid } of handleRows) {
        check('resolveHandleOwner', (await resolveHandleOwner(handle)) === uid, `${handle} → ${uid}`);
        if (uid === 'system') continue; // an org reservation, not a person
        const profile = await getUserProfileByHandle(handle);
        check(
            'getUserProfileByHandle',
            profile?.id === uid,
            profile ? `${handle} → ${profile.id}` : `${handle} resolved to nothing`,
        );
    }

    // --- organizations ------------------------------------------------------
    const orgRows = (await sql`SELECT id, slug, name FROM organizations ORDER BY id`) as {
        id: string;
        slug: string;
        name: string;
    }[];
    for (const org of orgRows) {
        const bySlug = await organizationService.getOrganizationBySlug(org.slug);
        check('getOrganizationBySlug', bySlug?.record.id === org.id, `${org.slug} → ${org.id}`);

        // The join that replaced the collectionGroup query plus the denormalized
        // `orgMemberships` map plus the custom-claim mirror.
        const members = (await sql`
            SELECT uid, role FROM organization_members WHERE org_id = ${org.id}
        `) as { uid: string; role: string }[];
        for (const m of members) {
            const mine = await organizationService.getUserOrganizations(m.uid);
            check(
                'getUserOrganizations',
                mine.some((o) => o.record.id === org.id),
                `${m.uid} (${m.role}) → ${mine.map((o) => o.record.id).join(', ') || 'nothing'}`,
            );
        }
    }
}

/**
 * The interactive transaction, against real Neon. PGlite cannot prove this.
 */
async function exerciseReservation(): Promise<void> {
    const sql = getSql();
    console.log('\nHandle reservation (live, against throwaway identities):');

    try {
        await ensureUserStub(PROBE_A);
        await ensureUserStub(PROBE_B);

        await claimHandle(PROBE_A, PROBE_HANDLE);
        check(
            'claimHandle writes both halves',
            (await resolveHandleOwner(PROBE_HANDLE)) === PROBE_A &&
                (await loadUserProfile(PROBE_A))?.handle === PROBE_HANDLE,
            `${PROBE_HANDLE} → ${PROBE_A}`,
        );

        // Idempotent — a UI that re-POSTs on focus must not 409 the user out of
        // their own name.
        let reaffirmed = true;
        await claimHandle(PROBE_A, PROBE_HANDLE).catch(() => {
            reaffirmed = false;
        });
        check('re-claiming your own name', reaffirmed, 'no-op success');

        // The contended path. Note what this does and does not prove: the row
        // exists, so this is the `FOR UPDATE` branch rather than the insert
        // race, and with one client it cannot demonstrate *blocking*. What it
        // does demonstrate is that a real pooled transaction against Neon
        // commits, rolls back, and raises `ConflictError` rather than a raw
        // 23505 — which is what the route turns into a 409.
        let conflicted = false;
        await claimHandle(PROBE_B, PROBE_HANDLE).catch((err) => {
            conflicted = err instanceof ConflictError;
        });
        check('a second claimant is refused', conflicted, 'ConflictError, not 23505');
        check(
            'the loser wrote nothing',
            (await loadUserProfile(PROBE_B))?.handle === '',
            'transaction rolled back',
        );

        // Rename: claim-and-release in one transaction.
        await claimHandle(PROBE_A, PROBE_HANDLE_2);
        check(
            'a rename releases the old name',
            (await resolveHandleOwner(PROBE_HANDLE)) === null &&
                (await resolveHandleOwner(PROBE_HANDLE_2)) === PROBE_A,
            `${PROBE_HANDLE} released, ${PROBE_HANDLE_2} claimed`,
        );
    } finally {
        await purgeOrphanedUser(PROBE_A).catch(() => {});
        await purgeOrphanedUser(PROBE_B).catch(() => {});
        const left = (await sql`
            SELECT count(*)::int AS n FROM users WHERE uid IN (${PROBE_A}, ${PROBE_B})
        `) as { n: number }[];
        const handlesLeft = (await sql`
            SELECT count(*)::int AS n FROM handles WHERE handle IN (${PROBE_HANDLE}, ${PROBE_HANDLE_2})
        `) as { n: number }[];
        check(
            'probes cleaned up',
            (left[0]?.n ?? 0) === 0 && (handlesLeft[0]?.n ?? 0) === 0,
            `${left[0]?.n ?? 0} user row(s), ${handlesLeft[0]?.n ?? 0} reservation(s) remaining`,
        );
    }
}

async function main(): Promise<void> {
    if (!isNeonConfigured()) {
        console.error('DATABASE_URL is not set or is not a postgres:// URI.');
        process.exitCode = 1;
        return;
    }

    const store = selectedStore();
    console.log(`Selected store: ${store}\n`);
    if (store !== 'postgres') {
        console.error('Expected the Postgres bindings to be selected. Aborting.');
        process.exitCode = 1;
        return;
    }

    await preflight();

    if (!PREFLIGHT_ONLY) {
        await readBack();
        await exerciseReservation();
    }

    console.log(
        failures === 0
            ? PREFLIGHT_ONLY
                ? '\nNo orphans — `migrate:prod` can apply 0005.'
                : '\nAll adapter reads and the live reservation succeeded.'
            : `\n${failures} check(s) FAILED — do not deploy.`,
    );
    if (failures > 0) process.exitCode = 1;
}

main()
    .catch((err) => {
        console.error(err);
        process.exitCode = 1;
    })
    .finally(() => closeNeonPool());
