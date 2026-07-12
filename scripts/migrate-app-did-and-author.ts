#!/usr/bin/env -S npx tsx
/**
 * One-time migration against the **antiphony-core** Firestore (NOT
 * vox-pop-simple). Two independent changes, done in one pass because they both
 * touch the same three documents:
 *
 *  1. **App DID move.** `did:web:voxpop.audio` -> `did:web:did.voxpop.audio`.
 *     Under Antiphony's app-as-repo-owner model the app DID is the *authority*
 *     segment of every post uri (`at://{appDid}/dev.antiphony.audio.post/{rkey}`),
 *     so it is baked into every stored StrongRef (`reply.parent.uri`,
 *     `reply.root.uri`). Those must be rewritten in lockstep with the
 *     `ANTIPHONY_APP_DIDS` pin — `parsePostId()` rejects any uri whose authority
 *     isn't the pinned app DID, so a half-applied migration breaks threading.
 *
 *     Note what does NOT change: post ids (rkeys), record CIDs (the cid is
 *     DAG-CBOR over the canonical lexicon projection — text/title/embed/reply/
 *     langs/labels/createdAt — and contains no DID), and the Vox Pop app-
 *     enrichment records (keyed by rkey, not uri).
 *
 *  2. **Author DID swap.** The homepage prompt is attributed to the app DID,
 *     which is wrong: the app is the repo owner, not the author. Reattribute it
 *     to the real "Vox Pop" account (vox-pop-audio.bsky.social). `authorDid` is
 *     a storage-layer attribution facet — not in the cid, not in the uri — so
 *     this is inert with respect to content addressing.
 *
 * Idempotent: re-running on migrated data is a no-op (the old DID is gone).
 *
 * Usage — credentials must be for the ANTIPHONY-CORE project:
 *   ADMIN_SERVICE_ACCOUNT_JSON='...' npx tsx scripts/migrate-app-did-and-author.ts --dry-run
 *   ADMIN_SERVICE_ACCOUNT_JSON='...' npx tsx scripts/migrate-app-did-and-author.ts
 */

import admin from 'firebase-admin';

const DRY_RUN = process.argv.includes('--dry-run');

const OLD_APP_DID = 'did:web:voxpop.audio';
const NEW_APP_DID = 'did:web:did.voxpop.audio';

/** The "Vox Pop" account — vox-pop-audio.bsky.social, handle -> voxpop.audio later. */
const VOXPOP_ACCOUNT_DID = 'did:plc:zp6xkzxo5uzgstgiy77iiz5j';
const VOXPOP_ACCOUNT_HANDLE = 'vox-pop-audio.bsky.social';

/** The synthetic user the Vox Pop brand posts as; becomes the org account. */
const VOXPOP_USER_ID = 'vox-pop-master';

const EXPECTED_PROJECT = 'antiphony-core';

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

/**
 * Guard against the single most damaging operator error here: running this with
 * vox-pop-simple credentials. The two projects have same-named collections
 * (`posts`/`users`), so a misfire would silently corrupt the wrong database.
 */
function assertTargetProject(): void {
    const projectId =
        (admin.app().options as { projectId?: string }).projectId ||
        process.env.GOOGLE_CLOUD_PROJECT ||
        process.env.GCLOUD_PROJECT;
    if (projectId !== EXPECTED_PROJECT) {
        throw new Error(
            `Refusing to run: credentials resolve to project "${projectId ?? '<unknown>'}", ` +
                `but this migration targets "${EXPECTED_PROJECT}".`,
        );
    }
}

/** Rewrite the authority of a post uri, leaving collection + rkey untouched. */
function rewriteUri(uri: unknown): string | null {
    if (typeof uri !== 'string') return null;
    const prefix = `at://${OLD_APP_DID}/`;
    if (!uri.startsWith(prefix)) return null;
    return `at://${NEW_APP_DID}/${uri.slice(prefix.length)}`;
}

async function migratePosts(db: FirebaseFirestore.Firestore): Promise<void> {
    const snap = await db.collection('posts').get();
    console.log(`\n[posts] scanning ${snap.size} document(s)`);

    for (const doc of snap.docs) {
        const data = doc.data();
        const update: Record<string, unknown> = {};

        // 1. StrongRef authority rewrite (replies only — prompts have no `reply`).
        const parentUri = rewriteUri(data.reply?.parent?.uri);
        const rootUri = rewriteUri(data.reply?.root?.uri);
        if (parentUri) update['reply.parent.uri'] = parentUri;
        if (rootUri) update['reply.root.uri'] = rootUri;

        // 2. Author reattribution: anything still authored *as the app* is the
        //    Vox Pop brand account. Matching on the old app DID (rather than a
        //    hardcoded rkey) keeps this correct if more such posts exist.
        if (data.authorDid === OLD_APP_DID) {
            update.authorDid = VOXPOP_ACCOUNT_DID;
        }

        if (Object.keys(update).length === 0) continue;

        console.log(`  ${doc.id} (${data.kind})`);
        for (const [k, v] of Object.entries(update)) console.log(`    ${k} -> ${String(v)}`);
        if (!DRY_RUN) await doc.ref.update(update);
    }
}

async function migrateUser(db: FirebaseFirestore.Firestore): Promise<void> {
    const ref = db.collection('users').doc(VOXPOP_USER_ID);
    const snap = await ref.get();
    if (!snap.exists) {
        console.warn(`\n[users] ${VOXPOP_USER_ID} not found — skipping`);
        return;
    }

    const bluesky = snap.data()?.bluesky ?? {};
    if (bluesky.did === VOXPOP_ACCOUNT_DID && bluesky.handle === VOXPOP_ACCOUNT_HANDLE) {
        console.log(`\n[users] ${VOXPOP_USER_ID} already migrated`);
        return;
    }

    // The old doc claimed handle `voxpop.audio` while pointing at the APP did —
    // the exact conflation this migration exists to undo. Point it at the real
    // account and tell the truth about the handle it actually holds today; flip
    // to `voxpop.audio` once the account adopts that handle PDS-side.
    console.log(`\n[users] ${VOXPOP_USER_ID}`);
    console.log(`    bluesky.did    ${bluesky.did} -> ${VOXPOP_ACCOUNT_DID}`);
    console.log(`    bluesky.handle ${bluesky.handle} -> ${VOXPOP_ACCOUNT_HANDLE}`);
    if (!DRY_RUN) {
        await ref.update({
            'bluesky.did': VOXPOP_ACCOUNT_DID,
            'bluesky.handle': VOXPOP_ACCOUNT_HANDLE,
            displayName: 'Vox Pop',
        });
    }
}

async function main(): Promise<void> {
    initAdmin();
    assertTargetProject();
    const db = admin.firestore();

    console.log(DRY_RUN ? '=== DRY RUN (no writes) ===' : '=== LIVE RUN ===');
    console.log(`app DID: ${OLD_APP_DID} -> ${NEW_APP_DID}`);

    await migratePosts(db);
    await migrateUser(db);

    console.log(
        DRY_RUN
            ? '\nDry run complete — no writes performed.'
            : '\nMigration complete. Confirm ANTIPHONY_APP_DIDS is pinned to the new app DID.',
    );
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
