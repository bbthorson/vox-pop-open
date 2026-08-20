import { getSql, closeNeonPool, isNeonConfigured } from '../src/lib/neon.js';
import { r2AvatarStore } from '../src/adapters/outbound/r2/avatar-store.js';
import { isR2Configured } from '../src/lib/r2.js';

/**
 * Copy avatars off Firebase Storage into R2 and repoint the rows that name them.
 *
 * ```bash
 * npm run migrate:avatars:prod -w @vox-pop/api -- --dry-run   # report, change nothing
 * npm run migrate:avatars:prod -w @vox-pop/api
 * ```
 *
 * `specs/future/cloudflare-migration.md` § 8.3 — "the one that is not a copy".
 * The audio blobs are content-addressed, so moving them is a copy under the same
 * name and is invisible to everything above. An avatar is addressed by a
 * **stored absolute URL whose host is Firebase's media endpoint**, so moving the
 * bucket means rewriting rows.
 *
 * ## Why this reads over plain HTTPS instead of the GCS SDK
 *
 * Because these objects are already world-readable — that is the whole reason
 * the URL can sit in a public profile — so the bytes are reachable with `fetch`
 * and the row's own URL is the address. That keeps this script free of
 * `firebase-admin`, which matters because it does not run on workerd and is
 * being deleted; a migration script that could only run before the deletion
 * would be a migration script that could not be re-run.
 *
 * ## The three traps from § 8.3, and what each one costs here
 *
 * 1. **It fails silently.** `avatar_url` is a nullable URL, so a row pointing at
 *    a dead host still validates. Nothing errors; avatars just stop rendering.
 *    There is no failing read to alert on — which is why this script verifies
 *    every copy with a `HEAD` before it rewrites the row, and why the last step
 *    of the runbook is *look at the images*.
 *
 * 2. **You cannot rewrite every row.** `PATCH /users/me` accepts any https URL
 *    and profile imports can supply one, so the column legitimately holds URLs
 *    this app did not author. The `WHERE` clause filters on **our** bucket host
 *    and leaves the rest alone.
 *
 * 3. **These objects are public, not signed.** The R2 side is a public bucket on
 *    a custom domain, a different configuration from the presigned path the
 *    audio blobs use — and it decides the URL shape, so the domain has to exist
 *    before this runs. `AVATAR_PUBLIC_BASE_URL` is what bakes into every row.
 *
 * ## Order of operations, which is the part that is not obvious
 *
 * Copy, verify, *then* rewrite — per row, not per phase. A row rewritten before
 * its object is readable is a broken avatar with no error attached to it. A row
 * left un-rewritten after a successful copy is merely a no-op that the next run
 * picks up. Those costs are not symmetric, so the cheap failure is the one to
 * prefer at every step.
 *
 * Idempotent: rows already on the new host do not match the filter, so a re-run
 * after a partial failure resumes rather than repeats.
 */

const DRY_RUN = process.argv.includes('--dry-run');

/**
 * The Firebase media host. Only URLs on this host are ours to rewrite — see
 * trap 2. Matched as a prefix including `/v0/b/`, so a lookalike hostname in a
 * user-supplied URL cannot slip through.
 */
const FIREBASE_MEDIA_PREFIX = 'https://firebasestorage.googleapis.com/v0/b/';

/** Tables carrying an `avatar_url` this app may have written. */
const TABLES = ['users', 'organizations'] as const;

interface Row {
    id: string;
    avatar_url: string;
}

/**
 * Pull the object key out of a Firebase media URL.
 *
 * Shape: `https://firebasestorage.googleapis.com/v0/b/{bucket}/o/{encodedKey}?alt=media`
 * — the key is percent-encoded *including its slashes* (`avatars%2Fu_1.png`),
 * which is exactly the encoding difference that makes this a rewrite rather than
 * a string swap. Returns null for anything that is not that shape, so an
 * unexpected URL is skipped rather than mangled.
 */
function keyFromFirebaseUrl(url: string): string | null {
    if (!url.startsWith(FIREBASE_MEDIA_PREFIX)) return null;
    const marker = '/o/';
    const start = url.indexOf(marker, FIREBASE_MEDIA_PREFIX.length);
    if (start === -1) return null;

    const encoded = url.slice(start + marker.length).split('?')[0];
    if (!encoded) return null;

    const key = decodeURIComponent(encoded);
    // Everything this app wrote lives under `avatars/`. A URL on our host
    // pointing anywhere else is not an avatar we minted, so leave it.
    return key.startsWith('avatars/') ? key : null;
}

/** Confirm the object is actually readable at its new public URL before trusting it. */
async function verifyPublished(publicUrl: string): Promise<boolean> {
    const res = await fetch(publicUrl, { method: 'HEAD' });
    return res.ok;
}

async function migrateTable(table: (typeof TABLES)[number]): Promise<{ moved: number; skipped: number; failed: number }> {
    const sql = getSql();
    const rows = (await sql`
        SELECT id, avatar_url FROM ${sql.unsafe(table)}
        WHERE avatar_url LIKE ${FIREBASE_MEDIA_PREFIX + '%'}
    `) as Row[];

    console.log(`\n[${table}] ${rows.length} row(s) still on the Firebase media host`);

    let moved = 0;
    let skipped = 0;
    let failed = 0;

    for (const row of rows) {
        const key = keyFromFirebaseUrl(row.avatar_url);
        if (!key) {
            console.log(`  [skip] ${row.id} — on our host but not an avatars/ key: ${row.avatar_url}`);
            skipped++;
            continue;
        }

        const target = r2AvatarStore.publicUrl(key);
        if (DRY_RUN) {
            console.log(`  [dry-run] ${row.id}\n      ${row.avatar_url}\n   -> ${target}`);
            moved++;
            continue;
        }

        try {
            // 1. Read the bytes from the URL the row itself names. These objects
            //    are public, so no credential is involved.
            const source = await fetch(row.avatar_url);
            if (!source.ok) {
                // A row pointing at an object that is already gone. Left alone
                // deliberately: rewriting it would move a broken link to a new
                // host and make it look migrated.
                console.log(`  [fail] ${row.id} — source unreadable (${source.status}); row left as-is`);
                failed++;
                continue;
            }

            const mimeType = source.headers.get('content-type') || 'application/octet-stream';
            const bytes = new Uint8Array(await source.arrayBuffer());

            // 2. Copy under the SAME key, so the two namespaces stay aligned and
            //    a re-run is a no-op rather than a duplicate.
            await r2AvatarStore.save(key, bytes, mimeType);

            // 3. Verify before rewriting. This is the step that turns § 8.3's
            //    silent failure into a loud one: a public bucket whose custom
            //    domain is not actually serving yet looks identical to a
            //    successful copy from the write side alone.
            if (!(await verifyPublished(target))) {
                console.log(`  [fail] ${row.id} — copied, but ${target} is not readable; row left as-is`);
                failed++;
                continue;
            }

            // 4. Only now, and scoped to this row's id rather than re-matching
            //    the pattern, so a concurrent write cannot be clobbered.
            await sql`
                UPDATE ${sql.unsafe(table)} SET avatar_url = ${target}
                WHERE id = ${row.id} AND avatar_url = ${row.avatar_url}
            `;
            console.log(`  [ok] ${row.id} -> ${target} (${bytes.byteLength} bytes)`);
            moved++;
        } catch (err) {
            console.log(`  [fail] ${row.id} — ${err instanceof Error ? err.message : String(err)}`);
            failed++;
        }
    }

    return { moved, skipped, failed };
}

async function main() {
    if (!isNeonConfigured()) {
        throw new Error('DATABASE_URL is not set. Use `migrate:avatars:prod`, or export it yourself.');
    }
    if (!isR2Configured()) {
        throw new Error('R2 is not configured. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY.');
    }
    if (!process.env.AVATAR_PUBLIC_BASE_URL) {
        throw new Error(
            'AVATAR_PUBLIC_BASE_URL is not set. It is the value written into every row — attach the ' +
                'R2 custom domain first, then set it here to exactly what the BFF is deployed with.',
        );
    }

    console.log(
        DRY_RUN
            ? '[avatars] DRY RUN — no bytes copied, no rows changed'
            : `[avatars] migrating to ${process.env.AVATAR_PUBLIC_BASE_URL}`,
    );

    const totals = { moved: 0, skipped: 0, failed: 0 };
    for (const table of TABLES) {
        const result = await migrateTable(table);
        totals.moved += result.moved;
        totals.skipped += result.skipped;
        totals.failed += result.failed;
    }

    console.log(
        `\n[avatars] ${totals.moved} moved, ${totals.skipped} skipped, ${totals.failed} failed`,
    );
    if (totals.failed > 0) {
        console.log('[avatars] re-run to retry the failures — rows already moved no longer match');
    }
    console.log(
        '\n[avatars] NOW LOOK AT THE IMAGES. A row pointing at a dead host still validates, so a\n' +
            '          broken avatar raises nothing anywhere. Do not make the GCS bucket private\n' +
            '          until a real profile page has rendered from the new origin.',
    );

    await closeNeonPool();
}

main().catch(async (err) => {
    console.error(err);
    await closeNeonPool();
    process.exit(1);
});
