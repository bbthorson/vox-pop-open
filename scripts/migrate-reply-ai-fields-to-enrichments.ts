#!/usr/bin/env -S npx tsx
/**
 * Stage 4a of the AI-enrichment split (specs/ai-enrichment-split.md).
 *
 * Backfills the AI-derived reply fields from canonical `replies/{id}`
 * documents into the enrichments namespace at
 * `enrichments/replies/items/{id}`. This is the prerequisite for
 * Stage 4b (the schema strip + single-write code change): once every
 * reply's AI data lives in the enrichment doc, the canonical
 * `ReplyRecordSchema` fields can be removed without the hydrator
 * losing data for replies created before Stage 2's dual-write began.
 *
 * Why a separate backfill step (vs. the spec's single-PR Stage 4):
 *   - Replies created BEFORE Stage 2 (PR #486) only have AI fields on
 *     canonical — their enrichment doc was never written. If Stage 4b
 *     stripped the schema before this backfill ran, those replies would
 *     show empty transcripts/sentiment until the migration caught up.
 *   - Running backfill FIRST (while canonical is still readable and
 *     dual-write is still active) is purely additive — zero risk. Then
 *     4b is safe because enrichment is the fully-populated source.
 *
 * Idempotent — re-running on an already-backfilled dataset is a no-op
 * for the 15 paid-tier fields (they overwrite with identical values)
 * and skips `notes` entirely when the enrichment doc already exists.
 *
 * By DEFAULT this script only backfills (additive). Pass
 * `--strip-canonical` to ALSO delete the AI fields from canonical via
 * FieldValue.delete() — but ONLY run that after Stage 4b's code (schema
 * strip + single-write) is deployed, otherwise the still-deployed
 * dual-write would immediately re-add the fields.
 *
 * Usage (with Firebase Admin credentials in the environment):
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/admin-sa.json \
 *     npx tsx scripts/migrate-reply-ai-fields-to-enrichments.ts [--dry-run] [--strip-canonical]
 *
 * Or with the production service account JSON inline:
 *   ADMIN_SERVICE_ACCOUNT_JSON='...' npx tsx scripts/migrate-reply-ai-fields-to-enrichments.ts --dry-run
 *
 * The script logs every action; use --dry-run to preview without writing.
 */

import admin from 'firebase-admin';

const DRY_RUN = process.argv.includes('--dry-run');
const STRIP_CANONICAL = process.argv.includes('--strip-canonical');

/**
 * The 15 paid-tier AI fields that move to the enrichment namespace.
 * Mirrors `AI_ENRICHMENT_FIELDS` in
 * `functions/src/services/replyEnrichmentDualWrite.ts` MINUS `notes`,
 * which has special handling (see below). Must stay in sync with
 * `ReplyEnrichmentRecordSchema` in packages/shared/types/records.ts.
 *
 * `waveformPeaks` and `audioDurationSec` are deliberately absent — they
 * stay on canonical (ffmpeg outputs, not paid-tier AI; see spec § 5).
 */
const PAID_TIER_FIELDS = [
    'aiStatus',
    'aiError',
    'aiSummary',
    'aiLabels',
    'transcription',
    'sentiment',
    'energyLevel',
    'engagementScore',
    'enhancedAudioUrl',
    'enhancedStoragePath',
    'socialVideoUrl',
    'socialVideoStoragePath',
    'socialVideoStatus',
    'socialVideoError',
    'socialVideoSourceAudio',
] as const;

function initAdmin(): void {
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

interface Counters {
    scanned: number;
    backfilled: number;       // replies where ≥1 paid-tier field was copied
    notesBackfilled: number;  // replies where `notes` was copied (enrichment doc was absent)
    notesPreserved: number;   // replies where `notes` was skipped (enrichment doc already existed)
    canonicalStripped: number;
    noAiFields: number;       // replies with no AI fields to migrate
    errors: number;
}

/**
 * Build the enrichment payload from a canonical reply's raw data.
 * Includes only the paid-tier fields that are actually present (so we
 * don't write `undefined`s). Returns an empty object if none present.
 */
function buildEnrichmentPayload(
    data: FirebaseFirestore.DocumentData,
): Record<string, unknown> {
    const payload: Record<string, unknown> = {};
    for (const field of PAID_TIER_FIELDS) {
        if (field in data && data[field] !== undefined) {
            payload[field] = data[field];
        }
    }
    return payload;
}

async function processReplyDoc(
    doc: FirebaseFirestore.QueryDocumentSnapshot,
    enrichments: FirebaseFirestore.CollectionReference,
    replies: FirebaseFirestore.CollectionReference,
    counters: Counters,
): Promise<void> {
    const data = doc.data();
    const payload = buildEnrichmentPayload(data);
    const hasNotesValue = typeof data.notes === 'string' && data.notes.length > 0;
    // The `notes` FIELD is present (even if empty/null) — relevant for the
    // strip path, which should clean up any leftover `notes` key.
    const hasNotesField = 'notes' in data;

    // Compute the canonical-strip set INDEPENDENTLY of the backfill (Gemini
    // review on #494): a reply that only has `notes` and whose enrichment
    // doc already exists produces an empty backfill payload — but it may
    // still need stripping under --strip-canonical. Coupling the two checks
    // (the original bug) skipped the strip in that case.
    const stripUpdate: Record<string, unknown> = {};
    if (STRIP_CANONICAL) {
        for (const field of PAID_TIER_FIELDS) {
            if (field in data) stripUpdate[field] = admin.firestore.FieldValue.delete();
        }
        // `notes` strip is tidiness only (already invisible — ReplyRecordSchema
        // never declared it; Zod strips on read). Use field-presence, not
        // value-truthiness, so empty/null `notes` keys get cleaned up too.
        if (hasNotesField) stripUpdate.notes = admin.firestore.FieldValue.delete();
    }
    const needsStrip = Object.keys(stripUpdate).length > 0;

    if (Object.keys(payload).length === 0 && !hasNotesValue && !needsStrip) {
        counters.noAiFields += 1;
        return;
    }

    // `notes` idempotency is doc-EXISTENCE based (see specs/ai-enrichment-split.md
    // § "The notes special case"): the enrichment doc is created lazily on the
    // first updateReplyNotes call (pre-Stage-2) or first transcribeAndScore
    // dual-write (post-Stage-2). If it exists, its `notes` field — present OR
    // absent — is authoritative (a user edit, a user clearing notes, or a
    // dual-write). Only backfill `notes` from canonical when the enrichment
    // doc does NOT exist at all. Only read the enrichment doc when there's a
    // notes value worth potentially backfilling (the 15 paid-tier fields
    // merge idempotently regardless of existence, so they need no read).
    let willBackfillNotes = false;
    let notesPreserved = false;
    if (hasNotesValue) {
        let enrichmentExists = false;
        try {
            enrichmentExists = (await enrichments.doc(doc.id).get()).exists;
        } catch (err) {
            console.error(`[migrate-ai] failed to read enrichment doc for ${doc.id}:`, err);
            counters.errors += 1;
            return;
        }
        if (enrichmentExists) {
            notesPreserved = true;
        } else {
            willBackfillNotes = true;
            payload.notes = data.notes;
        }
    }

    const needsWrite = Object.keys(payload).length > 0;

    if (DRY_RUN) {
        if (needsWrite) {
            const fieldList = Object.keys(payload).join(', ');
            console.log(`[migrate-ai] WOULD backfill reply ${doc.id}: { ${fieldList} }${willBackfillNotes ? ' (incl. notes — enrichment doc absent)' : ''}`);
            counters.backfilled += 1;
            if (willBackfillNotes) counters.notesBackfilled += 1;
        }
        if (notesPreserved) {
            counters.notesPreserved += 1;
            console.log(`[migrate-ai] reply ${doc.id}: notes on canonical but enrichment doc exists — would preserve enrichment-side notes`);
        }
        if (needsStrip) {
            console.log(`[migrate-ai] WOULD strip ${Object.keys(stripUpdate).length} field(s) from canonical replies/${doc.id}`);
        }
        return;
    }

    try {
        // Step 1: write to enrichment (creates the doc / merges fields).
        if (needsWrite) {
            await enrichments.doc(doc.id).set(payload, { merge: true });
            counters.backfilled += 1;
            if (willBackfillNotes) counters.notesBackfilled += 1;
            console.log(`[migrate-ai] backfilled reply ${doc.id}: ${Object.keys(payload).length} field(s)`);
        }
        if (notesPreserved) {
            counters.notesPreserved += 1;
            console.log(`[migrate-ai] reply ${doc.id}: notes on canonical but enrichment doc exists — preserved enrichment-side notes`);
        }

        // Step 2 (optional): strip the AI fields from canonical. Independent
        // of the backfill — runs whenever there's something to strip. Only
        // pass --strip-canonical AFTER Stage 4b code is deployed (otherwise
        // the still-active dual-write re-adds the fields).
        if (needsStrip) {
            await replies.doc(doc.id).update(stripUpdate);
            counters.canonicalStripped += 1;
            console.log(`[migrate-ai] stripped ${Object.keys(stripUpdate).length} field(s) from canonical replies/${doc.id}`);
        }
    } catch (err) {
        counters.errors += 1;
        console.error(`[migrate-ai] failed reply ${doc.id}:`, err);
    }
}

async function main(): Promise<void> {
    initAdmin();
    const db = admin.firestore();
    const replies = db.collection('replies');
    const enrichments = db.collection('enrichments').doc('replies').collection('items');

    console.log(`[migrate-ai] mode: ${DRY_RUN ? 'DRY RUN' : 'WRITE'}${STRIP_CANONICAL ? ' + STRIP-CANONICAL' : ' (backfill only)'}`);
    if (STRIP_CANONICAL && !DRY_RUN) {
        console.warn('[migrate-ai] WARNING: --strip-canonical deletes AI fields from canonical replies.');
        console.warn('[migrate-ai] Only run this AFTER Stage 4b code (schema strip + single-write) is deployed,');
        console.warn('[migrate-ai] otherwise the still-active dual-write will immediately re-add the fields.');
    }

    const counters: Counters = {
        scanned: 0,
        backfilled: 0,
        notesBackfilled: 0,
        notesPreserved: 0,
        canonicalStripped: 0,
        noAiFields: 0,
        errors: 0,
    };

    // Stream rather than `.get()` — the replies collection is the largest in
    // the system. Process sequentially so the per-doc enrichment read +
    // two-step write stay ordered and memory stays bounded.
    //
    // Sequential is a deliberate choice (Gemini review on #494 suggested
    // bounded concurrency for speed). This is a one-shot migration on a
    // pre-beta dataset (tens-to-hundreds of replies); sequential is fast
    // enough and avoids the verification risk of concurrent error
    // propagation / pause-resume bookkeeping in a prod data tool. If a
    // `--dry-run` ever reports a large `scanned` count (thousands+), adding
    // a bounded-concurrency pool here is a quick follow-up — the per-doc
    // handler is already independent (each reply → its own enrichment doc).
    await new Promise<void>((resolve, reject) => {
        let pending = Promise.resolve();
        const stream = replies.stream();
        stream.on('data', (doc: FirebaseFirestore.QueryDocumentSnapshot) => {
            counters.scanned += 1;
            pending = pending.then(() => processReplyDoc(doc, enrichments, replies, counters));
        });
        stream.on('end', () => {
            pending.then(resolve).catch(reject);
        });
        stream.on('error', reject);
    });

    console.log('[migrate-ai] summary:');
    console.log(`  scanned:                  ${counters.scanned}`);
    console.log(`  backfilled (≥1 field):    ${counters.backfilled}`);
    console.log(`  notes backfilled:         ${counters.notesBackfilled}`);
    console.log(`  notes preserved (skipped):${counters.notesPreserved}`);
    console.log(`  canonical stripped:       ${counters.canonicalStripped}`);
    console.log(`  no AI fields:             ${counters.noAiFields}`);
    console.log(`  errors:                   ${counters.errors}`);
    console.log(`  mode:                     ${DRY_RUN ? 'DRY RUN — no writes' : 'WRITE'}${STRIP_CANONICAL ? ' + STRIP' : ''}`);
}

main().catch((err) => {
    console.error('[migrate-ai] fatal error:', err);
    process.exit(1);
});
