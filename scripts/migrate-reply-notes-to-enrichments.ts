#!/usr/bin/env -S npx tsx
/**
 * One-time migration: move `notes` from canonical `replies/{id}` documents
 * to the new enrichments namespace at `enrichments/replies/items/{id}`.
 *
 * Why: see specs/data-separation.md § 3. Notes are per-viewer CRM
 * enrichment, not canonical record data. The namespace split keeps the
 * open-core schema clean for self-hosters.
 *
 * Idempotent — re-running on an already-migrated dataset is a no-op (the
 * canonical `replies/` documents won't have `notes` fields anymore).
 *
 * Usage (with Firebase Admin credentials in the environment):
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/admin-sa.json \
 *     npx tsx scripts/migrate-reply-notes-to-enrichments.ts [--dry-run]
 *
 * Or with the production service account JSON inline:
 *   ADMIN_SERVICE_ACCOUNT_JSON='...' npx tsx scripts/migrate-reply-notes-to-enrichments.ts
 *
 * The script logs every action; use --dry-run to preview without writing.
 */

import admin from 'firebase-admin';

const DRY_RUN = process.argv.includes('--dry-run');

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
    // Falls back to GOOGLE_APPLICATION_CREDENTIALS or default workload identity.
    admin.initializeApp();
}

async function processReplyDoc(
    doc: FirebaseFirestore.QueryDocumentSnapshot,
    enrichments: FirebaseFirestore.CollectionReference,
    replies: FirebaseFirestore.CollectionReference,
    counters: { candidates: number; migrated: number; skippedEmpty: number; errors: number },
): Promise<void> {
    const data = doc.data();
    if (!('notes' in data)) return;
    counters.candidates += 1;

    const notes = data.notes;
    if (typeof notes !== 'string' || notes.length === 0) {
        // Field present but empty/non-string — just strip from canonical
        // without writing to enrichments.
        counters.skippedEmpty += 1;
        if (!DRY_RUN) {
            try {
                await replies.doc(doc.id).update({
                    notes: admin.firestore.FieldValue.delete(),
                });
            } catch (err) {
                console.error(`[migrate-reply-notes] failed to strip empty notes from replies/${doc.id}:`, err);
                counters.errors += 1;
            }
        }
        console.log(`[migrate-reply-notes] reply ${doc.id}: empty/non-string notes — stripped from canonical only`);
        return;
    }

    if (DRY_RUN) {
        console.log(`[migrate-reply-notes] WOULD migrate reply ${doc.id}: notes=${JSON.stringify(notes.slice(0, 60))}${notes.length > 60 ? '…' : ''}`);
        counters.migrated += 1;
        return;
    }

    try {
        // Two-step write — not atomic, but the order is safe:
        //   1. Write to enrichments first (creates the new doc).
        //   2. Strip from canonical second.
        // If step 2 fails, the data is in both places (recoverable: re-run
        // the migration will be a no-op for step 1 and retry step 2). If
        // step 1 fails, nothing changed.
        await enrichments.doc(doc.id).set({ notes }, { merge: true });
        await replies.doc(doc.id).update({
            notes: admin.firestore.FieldValue.delete(),
        });
        counters.migrated += 1;
        console.log(`[migrate-reply-notes] migrated reply ${doc.id}`);
    } catch (err) {
        counters.errors += 1;
        console.error(`[migrate-reply-notes] failed reply ${doc.id}:`, err);
    }
}

async function main() {
    initAdmin();
    const db = admin.firestore();
    const replies = db.collection('replies');
    const enrichments = db.collection('enrichments').doc('replies').collection('items');

    console.log(`[migrate-reply-notes] mode: ${DRY_RUN ? 'DRY RUN' : 'WRITE'}`);

    const counters = { candidates: 0, migrated: 0, skippedEmpty: 0, errors: 0 };
    let scanned = 0;

    // Stream the replies collection rather than `.get()`-ing it all at once.
    // Pre-beta this is overkill (tens of replies max), but `stream()` keeps
    // memory bounded if/when the collection grows. Each `data` event yields
    // one `QueryDocumentSnapshot`; we process sequentially so the two-step
    // write per reply remains in order.
    await new Promise<void>((resolve, reject) => {
        let pending = Promise.resolve();
        const stream = replies.stream();
        stream.on('data', (doc: FirebaseFirestore.QueryDocumentSnapshot) => {
            scanned += 1;
            // Chain each per-doc handler so ordering is preserved + errors
            // surface as a single reject.
            pending = pending.then(() => processReplyDoc(doc, enrichments, replies, counters));
        });
        stream.on('end', () => {
            pending.then(resolve).catch(reject);
        });
        stream.on('error', reject);
    });

    console.log(`[migrate-reply-notes] scanned ${scanned} reply documents`);
    console.log('[migrate-reply-notes] summary:');
    console.log(`  candidates with notes field: ${counters.candidates}`);
    console.log(`  migrated to enrichments:     ${counters.migrated}`);
    console.log(`  empty/stripped only:         ${counters.skippedEmpty}`);
    console.log(`  errors:                      ${counters.errors}`);
    console.log(`  mode:                        ${DRY_RUN ? 'DRY RUN — no writes' : 'WRITE'}`);
}

main().catch((err) => {
    console.error('[migrate-reply-notes] fatal error:', err);
    process.exit(1);
});
