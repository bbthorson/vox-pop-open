#!/usr/bin/env -S npx tsx
/**
 * Step B of the signed-URL migration (specs/signed-url-migration.md).
 *
 * Revokes Firebase Storage download tokens on existing audio objects so
 * the legacy tokenized URLs (`firebasestorage.googleapis.com/...?token=...`)
 * stored in pre-Step-A records stop working. The token is a bearer
 * capability that bypasses `storage.rules` entirely — so without this,
 * the Step D rules flip wouldn't secure existing content.
 *
 * Revocation = clearing the `firebaseStorageDownloadTokens` custom-metadata
 * key (Firebase reads it as a comma-separated allowlist of valid tokens;
 * empty = no valid tokens, so every `?token=X` URL 403s).
 *
 * Scope: `prompts/` + `replies/` prefixes only — the audio paths whose
 * objects were uploaded via the Firebase client SDK + getDownloadURL
 * (pre-Step-A). **Avatars are deliberately excluded** — they're not part
 * of the audio migration, stay public, and are served directly via their
 * tokenized URL (`<img src={avatarUrl}>`, NOT through the proxy), so
 * revoking their tokens would break avatar display. The `audio/` prefix
 * (post-Step-A core-api uploads) is also skipped — those objects never
 * had a token minted.
 *
 * SEQUENCING — run this only AFTER:
 *   - Step A (PR #497) is deployed (new uploads are token-free).
 *   - Step C (PR #499) is deployed (RSS enclosures go through the proxy;
 *     otherwise revoking tokens 403s podcast clients still on raw URLs).
 * Playback is unaffected: every in-app + RSS consumer goes through the
 * audio proxy, which extracts the object PATH and generates a fresh
 * SIGNED URL (token-independent). This script only kills direct token
 * access — exactly the lockdown goal.
 *
 * Usage (Firebase Admin credentials in the environment):
 *   ADMIN_SERVICE_ACCOUNT_JSON='...' \
 *     npx tsx scripts/revoke-audio-download-tokens.ts --dry-run
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/sa.json \
 *     npx tsx scripts/revoke-audio-download-tokens.ts
 *
 * Bucket defaults to `vox-pop-simple.firebasestorage.app`; override with
 * STORAGE_BUCKET. Always `--dry-run` first to confirm counts + bucket.
 *
 * Idempotent — re-running skips objects whose token is already cleared.
 */

import admin from 'firebase-admin';

const DRY_RUN = process.argv.includes('--dry-run');
const BUCKET = process.env.STORAGE_BUCKET || 'vox-pop-simple.firebasestorage.app';

/**
 * Storage prefixes to process. Legacy Firebase-client-SDK uploads landed
 * under `prompts/` (getPromptStoragePath) and `replies/`
 * (getReplyStoragePath), both via getDownloadURL → tokenized. NOT
 * `avatars/` (must stay public + token-served) and NOT `audio/`
 * (post-Step-A core-api uploads — no token minted).
 */
const PREFIXES = ['prompts/', 'replies/'] as const;

const DOWNLOAD_TOKEN_KEY = 'firebaseStorageDownloadTokens';

function initAdmin(): void {
    if (admin.apps.length > 0) return;
    const json = process.env.ADMIN_SERVICE_ACCOUNT_JSON;
    if (json) {
        const credentials = JSON.parse(json);
        admin.initializeApp({
            credential: admin.credential.cert(credentials),
            projectId: credentials.project_id,
            storageBucket: BUCKET,
        });
        return;
    }
    admin.initializeApp({ storageBucket: BUCKET });
}

interface Counters {
    scanned: number;
    revoked: number;        // had a token, cleared it
    alreadyClear: number;   // no token present, skipped
    errors: number;
}

async function processFile(
    file: import('@google-cloud/storage').File,
    counters: Counters,
): Promise<void> {
    let tokens: string | undefined;
    try {
        // Authoritative read — the list response doesn't reliably include
        // custom metadata, so fetch it explicitly per object. Cheap enough
        // for a one-shot pre-beta migration.
        const [metadata] = await file.getMetadata();
        const custom = metadata.metadata as Record<string, string> | undefined;
        tokens = custom?.[DOWNLOAD_TOKEN_KEY];
    } catch (err) {
        counters.errors += 1;
        console.error(`[revoke-tokens] failed to read metadata for ${file.name}:`, err);
        return;
    }

    if (!tokens) {
        counters.alreadyClear += 1;
        return;
    }

    if (DRY_RUN) {
        counters.revoked += 1;
        console.log(`[revoke-tokens] WOULD revoke token(s) on ${file.name}`);
        return;
    }

    try {
        // `null` DELETES the custom-metadata key (canonical GCS revocation),
        // vs `''` which leaves an empty key lingering. Either revokes the
        // token, but null is cleaner.
        await file.setMetadata({ metadata: { [DOWNLOAD_TOKEN_KEY]: null } });
        counters.revoked += 1;
        console.log(`[revoke-tokens] revoked token(s) on ${file.name}`);
    } catch (err) {
        counters.errors += 1;
        console.error(`[revoke-tokens] failed to revoke ${file.name}:`, err);
    }
}

async function main(): Promise<void> {
    initAdmin();
    const bucket = admin.storage().bucket();

    console.log(`[revoke-tokens] bucket: ${bucket.name}`);
    console.log(`[revoke-tokens] prefixes: ${PREFIXES.join(', ')} (avatars/ + audio/ excluded)`);
    console.log(`[revoke-tokens] mode: ${DRY_RUN ? 'DRY RUN — no writes' : 'WRITE'}`);

    const counters: Counters = { scanned: 0, revoked: 0, alreadyClear: 0, errors: 0 };

    for (const prefix of PREFIXES) {
        // `for await...of` over the file stream: sequential + backpressured
        // (the loop body's await pauses the underlying stream so objects
        // aren't all buffered at once). Same memory-safety lesson as the
        // AI-enrichment backfill script (PR #498).
        //
        // Sequential is deliberate (Gemini #500 suggested a bounded-
        // concurrency pool for speed). One-shot, pre-beta dataset; sequential
        // is fast enough, and the `Promise.race` + active-set bookkeeping
        // adds verification risk to a prod data tool. `for await...of`
        // already gives the memory safety; a concurrency pool is a quick
        // follow-up if a --dry-run ever reports thousands+ of objects.
        const stream = bucket.getFilesStream({ prefix }) as AsyncIterable<
            import('@google-cloud/storage').File
        >;
        for await (const file of stream) {
            counters.scanned += 1;
            await processFile(file, counters);
        }
    }

    console.log('[revoke-tokens] summary:');
    console.log(`  scanned:        ${counters.scanned}`);
    console.log(`  revoked:        ${counters.revoked}`);
    console.log(`  already clear:  ${counters.alreadyClear}`);
    console.log(`  errors:         ${counters.errors}`);
    console.log(`  mode:           ${DRY_RUN ? 'DRY RUN — no writes' : 'WRITE'}`);
}

main().catch((err) => {
    console.error('[revoke-tokens] fatal error:', err);
    process.exit(1);
});
