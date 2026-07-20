#!/usr/bin/env -S npx tsx
/**
 * Backfill Antiphony transcription for replies created before the opt-in
 * (tech-debt #8).
 *
 * ## The problem this solves
 *
 * `reply-creation.ts` only started sending `processing: { transcribe: true }` on
 * 2026-07-20. Every reply created before that never opted in, so Antiphony has
 * no transcript for it and never will on its own — `runReplyEnrichment` reports
 * those as `unavailable / not-requested` forever. Without this backfill the
 * scoring pipeline covers new replies only, and reply search (#12b) stays
 * half-blind: it would silently fail to match anything older than the cutover,
 * which is a quieter version of the original #12 bug.
 *
 * `PATCH /api/v1/posts/{postId}` fixes each post **in place** — no re-upload, no
 * migration over audio bytes. So this is a batch job, not an architecture
 * change.
 *
 * ## Why it enumerates replies from Antiphony, not Firestore
 *
 * The obvious approach — query `enrichments/replies/items` — is wrong, and
 * quietly so. Those docs exist only for replies that were *enqueued* (post
 * 2026-07-20) or that the author touched (a note, an archive, a read). A reply
 * from before the cutover that nobody interacted with **has no enrichment doc at
 * all**, so a Firestore-driven backfill would skip exactly the replies that need
 * it most and report a clean run. Antiphony is the canonical list of replies;
 * this walks that.
 *
 * ## But Antiphony's post listing is PER-ACTOR, not global
 *
 * There is no "all posts" read. `GET /api/v1/posts` requires an
 * `X-Antiphony-Acting-Actor` header and 401s without it — a service token alone
 * buys nothing. The inbox query is `?rootAuthor=<uid>` acting as that same uid,
 * which returns every reply whose **thread root** the uid authored (i.e. that
 * creator's whole inbox, nested replies included). That is exactly what the
 * BFF's own feed does (`replies.ts:300`).
 *
 * So "every reply" is the **union over creators**, and this script walks that:
 * either one uid (`--uid`) or every Vox Pop user (default, read from the
 * `users` collection — Firestore is the source of *creators*, Antiphony the
 * source of *replies*).
 *
 * ## Listing and patching use DIFFERENT acting actors
 *
 * Easy to get wrong, and it fails as a 403 on exactly the replies that matter:
 *
 *   - **Listing** acts as the **inbox owner** (`rootAuthor=<uid>` as `uid`) —
 *     that's whose inbox is being enumerated.
 *   - **Patching** acts as the **post's own `authorId`** — Antiphony scopes
 *     mutation authority to the author, and a reply is written by the *replier*,
 *     not the creator being enumerated.
 *
 * Acting as the inbox owner for both works only for a creator's self-replies
 * and 403s on every genuine audience reply.
 *
 * ## What it writes
 *
 * Two things per reply, and both matter:
 *   1. `PATCH` to Antiphony, opting the post into transcription.
 *   2. `aiStatus: 'pending'` + `aiAttemptedAt` on the enrichment doc — this is
 *      what puts the reply in the sweep's work queue. Without it the transcript
 *      would eventually land at Antiphony and nothing would ever notice.
 *      (`aiAttemptedAt` specifically: the sweep orders by it, and Firestore
 *      `orderBy` silently excludes documents missing the field.)
 *
 * Idempotent. Replies that already have a `transcribe` stage are skipped, so
 * re-running after a partial failure only touches what's left.
 *
 * ## Usage
 *
 * **Run `--dry-run` first.** It writes to neither system.
 *
 * Scoped to one creator — needs **no Firebase credentials at all**, since the
 * uid is supplied rather than looked up. This is the whole job while Vox Pop has
 * one creator:
 *
 *   ANTIPHONY_API_BASE_URL=https://api.antiphony.dev \
 *   ANTIPHONY_SERVICE_TOKEN=<token> \
 *     npx tsx scripts/backfill-reply-transcription.ts --uid <uid> --dry-run
 *
 * All creators — reads the `users` collection, so it needs Application Default
 * Credentials (`gcloud auth application-default login`) or an explicit service
 * account, even for a dry run:
 *
 *   ANTIPHONY_API_BASE_URL=… ANTIPHONY_SERVICE_TOKEN=… \
 *     npx tsx scripts/backfill-reply-transcription.ts [--dry-run] [--limit N]
 *
 * `--limit N` caps replies examined **per creator**, for chunking a large run.
 */

import admin from 'firebase-admin';
import { z } from 'zod';

/**
 * The slice of Antiphony's post-list response this script depends on.
 *
 * Validated rather than cast (CLAUDE.md: "Zod validates every DB read and API
 * input/output"). The failure this prevents is specific and silent: if Antiphony
 * renamed `items` or moved `authorId`, a cast would keep compiling, `posts`
 * would read as `[]`, and the script would report `examined=0 … failed=0` — a
 * clean run that did nothing. `.passthrough()` keeps unknown fields so a
 * *widened* upstream response is not treated as an error.
 */
const PostViewSchema = z
    .object({
        uri: z.string(),
        kind: z.string(),
        /** The *reply's* author — usually a replier, not the inbox owner. */
        authorId: z.string(),
        embed: z
            .object({
                processing: z.object({ transcribe: z.string().optional() }).passthrough().optional(),
            })
            .passthrough()
            .optional(),
    })
    .passthrough();

const PostListSchema = z.object({
    data: z.object({
        items: z.array(PostViewSchema).default([]),
        nextCursor: z.string().nullish(),
    }),
});

const DRY_RUN = process.argv.includes('--dry-run');

const limitArg = process.argv.indexOf('--limit');
/** Cap on replies examined **per creator** (not overall). */
const LIMIT = limitArg !== -1 ? Number(process.argv[limitArg + 1]) : Infinity;

const uidArg = process.argv.indexOf('--uid');
/** Restrict to one creator's inbox; skips the Firestore user lookup entirely. */
const ONLY_UID = uidArg !== -1 ? process.argv[uidArg + 1] : undefined;

const BASE_URL = process.env.ANTIPHONY_API_BASE_URL;
const SERVICE_TOKEN = process.env.ANTIPHONY_SERVICE_TOKEN;

/** Antiphony's max page size for `GET /posts`. */
const PAGE_SIZE = 100;

/**
 * Pause between PATCHes. Each one kicks off a transcription job upstream, so a
 * backfill over a large corpus is a sustained load spike on a service that is
 * also serving live traffic. Slow and finished beats fast and rate-limited.
 */
const PATCH_DELAY_MS = 250;

type PostView = z.infer<typeof PostViewSchema>;

function requireEnv(): { baseUrl: string; token: string } {
    if (!BASE_URL || !SERVICE_TOKEN) {
        console.error(
            'Error: ANTIPHONY_API_BASE_URL and ANTIPHONY_SERVICE_TOKEN are both required.',
        );
        process.exit(1);
    }
    return { baseUrl: BASE_URL.replace(/\/$/, ''), token: SERVICE_TOKEN };
}

/** Recover a post id from its `at://` uri — the id is the last path segment. */
function postIdFromUri(uri: string): string {
    return uri.slice(uri.lastIndexOf('/') + 1);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function antiphony(
    method: 'GET' | 'PATCH',
    path: string,
    /**
     * `X-Antiphony-Acting-Actor`. **Not optional in practice** — Antiphony 401s
     * every `/posts` read without it ("X-Antiphony-Acting-Actor header required
     * for this endpoint"), service token or no. The token authenticates the
     * *app*; this scopes the request to a *user*.
     */
    actingActor: string,
    body?: unknown,
): Promise<{ ok: boolean; status: number; data?: unknown }> {
    const { baseUrl, token } = requireEnv();
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
            'X-Antiphony-Acting-Actor': actingActor,
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: unknown;
    try {
        data = text ? JSON.parse(text) : undefined;
    } catch {
        data = undefined;
    }
    return { ok: res.ok, status: res.status, data };
}

/**
 * Firebase Admin, initialised lazily.
 *
 * Lazy so that `--uid <uid> --dry-run` needs **no Firebase credentials at all**:
 * the uid is supplied rather than looked up, and a dry run writes nothing.
 * Requiring credentials for the safe, read-only preview would make it harder to
 * run than the destructive live pass — exactly backwards.
 */
function db() {
    if (!admin.apps.length) {
        admin.initializeApp({
            credential: process.env.ADMIN_SERVICE_ACCOUNT_JSON
                ? admin.credential.cert(JSON.parse(process.env.ADMIN_SERVICE_ACCOUNT_JSON))
                : admin.credential.applicationDefault(),
        });
    }
    return admin.firestore();
}

const enrichmentItems = () => db().collection('enrichments').doc('replies').collection('items');

/**
 * The creators whose inboxes to walk. Antiphony has no global post listing, so
 * "every reply" is the union over every Vox Pop user's `rootAuthor` query.
 */
async function creatorUids(): Promise<string[]> {
    if (ONLY_UID) return [ONLY_UID];
    const snap = await db().collection('users').select().get(); // ids only
    return snap.docs.map((d) => d.id);
}

/** Backfill one creator's inbox. Returns per-creator counts. */
async function backfillCreator(uid: string) {
    let cursor: string | undefined;
    let seen = 0;
    let patched = 0;
    let skipped = 0;
    let failed = 0;

    while (seen < LIMIT) {
        // Mirrors the BFF's own feed query (`replies.ts:300`): every reply whose
        // thread ROOT this uid authored — their whole inbox, nested replies
        // included, which is what `rootAuthor` means (not `reply.parent`).
        const qs = new URLSearchParams({ rootAuthor: uid, limit: String(PAGE_SIZE) });
        if (cursor) qs.set('cursor', cursor);

        const page = await antiphony('GET', `/api/v1/posts?${qs}`, uid);
        if (!page.ok) {
            console.error(`  ✗ listing failed for ${uid} (HTTP ${page.status}) — skipping creator`);
            failed++;
            break;
        }

        const parsed = PostListSchema.safeParse(page.data);
        if (!parsed.success) {
            // Loud, not silent. A shape change here would otherwise look exactly
            // like "this creator has no replies" and the run would report success.
            console.error(`  ✗ unexpected list response for ${uid}: ${parsed.error.message}`);
            failed++;
            break;
        }
        const posts = parsed.data.data.items;
        if (posts.length === 0) break;

        for (const post of posts) {
            if (seen >= LIMIT) break;
            seen++;

            const postId = postIdFromUri(post.uri);
            const stage = post.embed?.processing?.transcribe;

            if (stage !== undefined) {
                // Already opted in (any stage, including `failed`/`skipped` —
                // re-requesting those would just repeat the same outcome).
                skipped++;
                continue;
            }

            if (DRY_RUN) {
                console.log(`  would patch ${postId}`);
                patched++;
                continue;
            }

            // Act as the post's OWN author, not the inbox owner. Listing and
            // mutating take different actors: `rootAuthor=<uid>` lists a
            // creator's inbox, but PATCH authority belongs to whoever wrote the
            // post — and a reply is usually written by a replier, not the
            // creator. Acting as `uid` here 403s on every reply the creator
            // didn't write themselves, which is nearly all of them.
            const res = await antiphony(
                'PATCH',
                `/api/v1/posts/${postId}`,
                post.authorId,
                { processing: { transcribe: true } },
            );

            if (!res.ok) {
                console.error(`  ✗ ${postId} — PATCH failed (HTTP ${res.status})`);
                failed++;
                continue;
            }

            // Enqueue for the sweep. Merge-write so an existing doc's notes /
            // status / read-state are untouched.
            await enrichmentItems().doc(postId).set(
                { aiStatus: 'pending', aiAttemptedAt: new Date() },
                { merge: true },
            );

            console.log(`  ✓ ${postId}`);
            patched++;
            await sleep(PATCH_DELAY_MS);
        }

        cursor = parsed.data.data.nextCursor ?? undefined;
        if (!cursor) break;
    }

    return { seen, patched, skipped, failed };
}

async function main() {
    requireEnv();

    console.log(DRY_RUN ? '── DRY RUN — nothing will be written ──' : '── LIVE RUN ──');

    const uids = await creatorUids();
    console.log(
        ONLY_UID
            ? `Scoped to one creator: ${ONLY_UID}`
            : `Walking ${uids.length} creator inbox(es).`,
    );

    const total = { seen: 0, patched: 0, skipped: 0, failed: 0 };

    for (const uid of uids) {
        const r = await backfillCreator(uid);
        // Only announce creators that had something, so a run across many users
        // with empty inboxes stays readable.
        if (r.seen > 0) {
            console.log(
                `  ${uid}: examined=${r.seen} patched=${r.patched} already=${r.skipped} failed=${r.failed}`,
            );
        }
        total.seen += r.seen;
        total.patched += r.patched;
        total.skipped += r.skipped;
        total.failed += r.failed;
    }

    console.log(
        `\nDone. creators=${uids.length} examined=${total.seen} ` +
            `patched=${total.patched} already-opted-in=${total.skipped} failed=${total.failed}`,
    );
    if (total.failed > 0) {
        console.log('Re-run to retry the failures — the script is idempotent.');
        process.exit(1);
    }
    if (!DRY_RUN && total.patched > 0) {
        console.log(
            'Transcription is asynchronous: the sweep will score these as transcripts land.',
        );
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
