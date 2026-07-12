#!/usr/bin/env -S npx tsx
/**
 * Stream 4 F6 — delete the legacy Vox Pop content from **vox-pop-simple**
 * Firestore. The keepers (2 prompts + 1 reply) already live in antiphony-core
 * as `dev.antiphony.audio.post` records, blobs and all, so nothing here needs
 * exporting first — this is a pure teardown.
 *
 * ⚠️ DO NOT RUN THIS YET. ⚠️
 *
 * apps/web (inbox) and the marketing homepage embed still read these documents
 * through core-api — the front ends are not on the BFF yet (Stream 4 F5), and
 * the homepage embed still points at the LEGACY prompt id via
 * NEXT_PUBLIC_DEMO_PROMPT_ID. Running this now empties the live dashboard and
 * 404s the homepage widget.
 *
 * Preconditions, all of which must be true first:
 *   1. F5 landed: apps/web reads the BFF (VOXPOP_API_BASE_URL set in prod).
 *   2. The marketing embed points at the Antiphony rkey, not the legacy id.
 *   3. This script has been run with --dry-run and the output reviewed.
 *
 * Deliberately NOT touched: Cloud Storage. The legacy audio objects in
 * vox-pop-simple are the source blobs that were copied into antiphony-core;
 * deleting Firestore rows is reversible-ish, deleting bytes is not. Sweep
 * storage as a separate, later decision.
 *
 * Usage:
 *   ADMIN_SERVICE_ACCOUNT_JSON='...' npx tsx scripts/nuke-legacy-content.ts --dry-run
 *   ADMIN_SERVICE_ACCOUNT_JSON='...' npx tsx scripts/nuke-legacy-content.ts --confirm
 */

import admin from 'firebase-admin';

const DRY_RUN = !process.argv.includes('--confirm');
const EXPECTED_PROJECT = 'vox-pop-simple';

/**
 * Prompts whose content was carried into Antiphony and which the LIVE surfaces
 * still serve from here. They are only safe to delete once the front ends read
 * the BFF; pass --include-mirrored after that cutover to sweep them too.
 */
const MIRRORED_PROMPT_IDS = new Set([
    'UL1c2yElXikexuDRLxmp', // "What's on your mind?" — the homepage embed
    'RbfydjNn1wBCkFa2SQrH', // "Help me make VoxPop amazing"
]);
const INCLUDE_MIRRORED = process.argv.includes('--include-mirrored');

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
    admin.initializeApp();
}

function assertTargetProject(): void {
    const projectId =
        (admin.app().options as { projectId?: string }).projectId ||
        process.env.GOOGLE_CLOUD_PROJECT ||
        process.env.GCLOUD_PROJECT;
    if (projectId !== EXPECTED_PROJECT) {
        throw new Error(
            `Refusing to run: credentials resolve to project "${projectId ?? '<unknown>'}", ` +
                `but this teardown targets "${EXPECTED_PROJECT}".`,
        );
    }
}

async function main(): Promise<void> {
    initAdmin();
    assertTargetProject();
    const db = admin.firestore();

    console.log(DRY_RUN ? '=== DRY RUN (no deletes) ===' : '=== LIVE DELETE ===');

    const prompts = await db.collection('prompts').get();
    const doomedPrompts = prompts.docs.filter(
        (d) => INCLUDE_MIRRORED || !MIRRORED_PROMPT_IDS.has(d.id),
    );

    console.log(`\n[prompts] ${doomedPrompts.length} of ${prompts.size} to delete`);
    for (const d of doomedPrompts) {
        console.log(`  - ${d.id}  "${d.data().title ?? ''}"`);
    }
    const kept = prompts.size - doomedPrompts.length;
    if (kept > 0) {
        console.log(`  (keeping ${kept} still served by the live front ends — see --include-mirrored)`);
    }

    // Replies hang off prompts by promptId. Delete replies for the doomed
    // prompts plus their enrichment docs (enrichments/replies/items/{replyId}),
    // which are keyed by the legacy reply id and orphan otherwise.
    const doomedIds = new Set(doomedPrompts.map((d) => d.id));
    const replies = await db.collection('replies').get();
    const doomedReplies = replies.docs.filter((d) => doomedIds.has(d.data().promptId));
    console.log(`\n[replies] ${doomedReplies.length} of ${replies.size} to delete`);

    if (DRY_RUN) {
        console.log('\nDry run complete — nothing deleted. Re-run with --confirm.');
        return;
    }

    const enrichments = db.collection('enrichments').doc('replies').collection('items');
    let batch = db.batch();
    let ops = 0;
    // Firestore caps a batch at 500 writes; each reply costs 2 (doc + enrichment).
    const flush = async () => {
        if (ops === 0) return;
        await batch.commit();
        batch = db.batch();
        ops = 0;
    };

    for (const r of doomedReplies) {
        batch.delete(r.ref);
        batch.delete(enrichments.doc(r.id));
        ops += 2;
        if (ops >= 400) await flush();
    }
    for (const p of doomedPrompts) {
        batch.delete(p.ref);
        ops += 1;
        if (ops >= 400) await flush();
    }
    await flush();

    console.log(
        `\nDeleted ${doomedReplies.length} replies (+ enrichments) and ${doomedPrompts.length} prompts.`,
    );
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
