#!/usr/bin/env -S npx tsx
/**
 * One-time migration: move per-viewer CRM notes/tags from the legacy
 * per-handle store at `users/{viewerUid}/crm/{targetHandle}` to the new
 * people-enrichment namespace at
 * `enrichments/people/items/{viewerUid}_{targetUid}` (Option D composite key).
 *
 * Why: see specs/people-enrichment-split.md. The legacy store keyed CRM data
 * by the target's *handle* (mutable — orphans on rename). The enrichment
 * namespace keys by the immutable target uid, and is served by the BFF at
 * `/api/v1/people/{targetUid}/notes` rather than core-api. (That surface was
 * briefly its own `apps/relationships` deployable; the storage layout this
 * script writes is unchanged by the fold-in.)
 *
 * Re-keying requires a handle → uid lookup (the `handles/{handle}.uid` doc,
 * the same resolution core-api's `resolveHandle` uses). Rows whose handle no
 * longer resolves are logged as orphans and LEFT IN PLACE for manual review
 * (not deleted) — a rename or deletion since the note was written.
 *
 * Idempotent — re-running is a no-op for already-migrated rows (their source
 * `crm/{handle}` doc was deleted after a successful write).
 *
 * Usage (with Firebase Admin credentials in the environment):
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/admin-sa.json \
 *     npx tsx scripts/migrate-crm-notes-to-enrichments.ts [--dry-run]
 *
 *   ADMIN_SERVICE_ACCOUNT_JSON='...' npx tsx scripts/migrate-crm-notes-to-enrichments.ts
 *
 * Use --dry-run to preview without writing.
 */

import admin from 'firebase-admin';

const DRY_RUN = process.argv.includes('--dry-run');

/**
 * Composite enrichment doc id. Mirrors `personEnrichmentId` in
 * `@vox-pop/hosted` — inlined here to keep this standalone script free of
 * workspace path-alias resolution. Keep in sync with that source of truth.
 */
function personEnrichmentId(viewerUid: string, targetUid: string): string {
    return `${viewerUid}_${targetUid}`;
}

function initAdmin() {
    if (admin.apps.length > 0) return;
    const json = process.env.ADMIN_SERVICE_ACCOUNT_JSON;
    if (json) {
        const credentials = JSON.parse(json);
        admin.initializeApp({
            credential: admin.credential.cert(credentials),
            projectId: credentials.project_id,
        });
        return;
    }
    admin.initializeApp();
}

interface Counters {
    scanned: number;
    migrated: number;
    skippedEmpty: number;
    orphans: number;
    errors: number;
}

// Cache handle→uid: many viewers commonly have notes about the same target,
// so resolving each unique handle once avoids redundant `handles/{handle}`
// reads. `null` (handle doesn't resolve) is cached too — distinguished from
// "not yet looked up" via `.has()`.
const handleCache = new Map<string, string | null>();

/** Resolve a handle to its owning uid via `handles/{handle}.uid` (cached). */
async function resolveHandle(
    db: FirebaseFirestore.Firestore,
    handle: string,
): Promise<string | null> {
    if (handleCache.has(handle)) return handleCache.get(handle)!;
    const snap = await db.collection('handles').doc(handle).get();
    const uid = snap.exists ? ((snap.data()?.uid as string | undefined) ?? null) : null;
    handleCache.set(handle, uid);
    return uid;
}

async function processCrmDoc(
    doc: FirebaseFirestore.QueryDocumentSnapshot,
    db: FirebaseFirestore.Firestore,
    enrichments: FirebaseFirestore.CollectionReference,
    counters: Counters,
): Promise<void> {
    // `users/{viewerUid}/crm/{targetHandle}` — derive the viewer from the
    // grandparent doc, the target handle from the doc id. collectionGroup('crm')
    // matches ANY `crm` subcollection anywhere, so guard that the grandparent
    // collection is `users` before processing (skip stray `crm` collections
    // someone might add elsewhere in future).
    const grandparent = doc.ref.parent.parent;
    if (!grandparent || grandparent.parent?.id !== 'users') {
        counters.errors += 1;
        console.error(`[migrate-crm-notes] crm doc ${doc.ref.path} is not under users/ — skipped`);
        return;
    }
    const viewerUid = grandparent.id;
    const targetHandle = doc.id;

    const data = doc.data();
    const notes = typeof data.notes === 'string' ? data.notes : '';
    const tags = Array.isArray(data.tags)
        ? data.tags.filter((t): t is string => typeof t === 'string')
        : [];

    // Nothing worth migrating — strip the empty source doc (write mode only).
    if (notes.length === 0 && tags.length === 0) {
        counters.skippedEmpty += 1;
        if (!DRY_RUN) {
            try {
                await doc.ref.delete();
            } catch (err) {
                counters.errors += 1;
                console.error(`[migrate-crm-notes] failed to delete empty ${doc.ref.path}:`, err);
            }
        }
        console.log(`[migrate-crm-notes] ${viewerUid}/${targetHandle}: empty — source removed only`);
        return;
    }

    const targetUid = await resolveHandle(db, targetHandle);
    if (!targetUid) {
        // Handle no longer resolves (renamed / deleted). Leave the source in
        // place so a human can decide. Do NOT delete or guess a uid.
        counters.orphans += 1;
        console.warn(
            `[migrate-crm-notes] ORPHAN ${viewerUid}/${targetHandle}: handle does not resolve to a uid — left in place`,
        );
        return;
    }

    const targetDocId = personEnrichmentId(viewerUid, targetUid);

    if (DRY_RUN) {
        counters.migrated += 1;
        console.log(
            `[migrate-crm-notes] WOULD migrate ${viewerUid}/${targetHandle} -> enrichments/people/items/${targetDocId} (notes=${notes.length}c, tags=${tags.length})`,
        );
        return;
    }

    try {
        // Two-step write (not atomic, but safe ordering):
        //   1. Write the enrichment doc (merge — preserves any aliases already
        //      set by an earlier merge on the same person).
        //   2. Delete the legacy source doc.
        // If step 2 fails, data is in both places; a re-run re-does step 1 as a
        // no-op and retries the delete.
        const payload: Record<string, unknown> = {
            lastUpdated: admin.firestore.FieldValue.serverTimestamp(),
        };
        if (notes.length > 0) payload.notes = notes;
        if (tags.length > 0) payload.tags = tags;

        await enrichments.doc(targetDocId).set(payload, { merge: true });
        await doc.ref.delete();
        counters.migrated += 1;
        console.log(`[migrate-crm-notes] migrated ${viewerUid}/${targetHandle} -> ${targetDocId}`);
    } catch (err) {
        counters.errors += 1;
        console.error(`[migrate-crm-notes] failed ${viewerUid}/${targetHandle}:`, err);
    }
}

async function main() {
    initAdmin();
    const db = admin.firestore();
    const enrichments = db.collection('enrichments').doc('people').collection('items');

    console.log(`[migrate-crm-notes] mode: ${DRY_RUN ? 'DRY RUN' : 'WRITE'}`);

    const counters: Counters = { scanned: 0, migrated: 0, skippedEmpty: 0, orphans: 0, errors: 0 };

    // Collection-group query over every `crm` subcollection across all users.
    // `for await...of` over the stream processes docs one at a time and
    // respects backpressure — no buffering of all docs/promises in memory —
    // while keeping each two-step write strictly ordered.
    // `.stream()`'s async-iterator is typed as `string | Buffer` (generic Node
    // Readable); at runtime it yields QueryDocumentSnapshots, so cast through
    // unknown.
    const stream = db.collectionGroup('crm').stream();
    for await (const doc of stream) {
        counters.scanned += 1;
        await processCrmDoc(
            doc as unknown as FirebaseFirestore.QueryDocumentSnapshot,
            db,
            enrichments,
            counters,
        );
    }

    console.log('[migrate-crm-notes] summary:');
    console.log(`  scanned crm docs:        ${counters.scanned}`);
    console.log(`  migrated to enrichments: ${counters.migrated}`);
    console.log(`  empty/removed only:      ${counters.skippedEmpty}`);
    console.log(`  orphans (left in place): ${counters.orphans}`);
    console.log(`  errors:                  ${counters.errors}`);
    console.log(`  mode:                    ${DRY_RUN ? 'DRY RUN — no writes' : 'WRITE'}`);
}

main().catch((err) => {
    console.error('[migrate-crm-notes] fatal error:', err);
    process.exit(1);
});
