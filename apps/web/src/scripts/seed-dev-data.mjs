/**
 * Seeds the local Firebase emulator with a known dev fixture so Claude and
 * Playwright can hit real editorial pages end-to-end.
 *
 * Creates / upserts:
 *   - handles/devtester              → { uid: 'dev-test-user-001' }
 *   - users/dev-test-user-001        → populated ProfileView fields (tier: free)
 *   - users/dev-pro-user-001         → the same, at tier: creator_pro
 *   - prompts/seed-prompt-audio      → audio prompt (no replies yet)
 *   - prompts/seed-prompt-text-only  → text-only prompt (description only)
 *   - prompts/seed-prompt-replies    → audio prompt with 2 seeded replies
 *   - replies/seed-reply-1, seed-reply-2 → on seed-prompt-replies
 *
 * Idempotent: safe to run repeatedly. Re-running updates existing docs
 * rather than duplicating.
 *
 * Usage:
 *   1. Start emulators: `npm run dev:emulators` (from apps/web)
 *   2. In another shell: `npm run seed:dev -w @vox-pop/web`
 *
 * Or run both together via `npm run dev:full`.
 *
 * SECURITY: This script is only useful against a local emulator. It defaults
 * FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST if they're unset —
 * never point these at production.
 */

import admin from 'firebase-admin';

// Default to the same project ID the Next Admin SDK uses (see
// apps/web/src/lib/firebase/admin.ts). If this mismatches, the seed writes
// to a different Firestore scope and the app can't see it.
const PROJECT_ID =
    process.env.GCLOUD_PROJECT ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    'vox-pop-simple';

// Point the Admin SDK at the local emulator before init.
if (!process.env.FIRESTORE_EMULATOR_HOST) {
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
}
if (!process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
}

if (!admin.apps.length) {
    admin.initializeApp({ projectId: PROJECT_ID });
}

const db = admin.firestore();
const auth = admin.auth();

// A missing optional field should leave the field out, not abort the run. The
// default SDK behaviour is to throw on `undefined`, which is how one fixture
// without a `tier` took down the entire seed — and with it `npm run dev:stack`,
// which runs this before any server starts. The field-level bug is fixed below;
// this makes the next one a gap in the fixture rather than an outage.
db.settings({ ignoreUndefinedProperties: true });

// ─── Fixture constants ─────────────────────────────────────────────────────

const TEST_USER = {
    uid: 'dev-test-user-001',
    handle: 'devtester',
    phoneNumber: '+15555555555',
    displayName: 'Dev Test User',
    bio: 'Audio-first conversations with listeners. Seeded for local dev and Playwright.',
    // Deliberately free: this is the account dev-login lands on by default, so
    // the default local experience is the one most users have — every paid gate
    // closed, every upsell visible. A pro-by-default fixture is how an upsell
    // regression ships unnoticed.
    tier: 'free',
};

/**
 * A paid account, so the standard gate test pair — free → upsell,
 * `creator_pro` → feature — is runnable at all.
 *
 * Before this existed nothing wrote `UserRecord.tier`, which meant the "pro"
 * half of every gate test had no way to be set up: locally, in Playwright, or
 * by hand. Log in as this one via `/dev-login` ("Sign in as Creator Pro").
 *
 * Carries the full provenance cluster rather than a bare `tier`, because the
 * fixture should be shaped like a record the real grant path produces — a seed
 * that writes a field combination production never writes is a fixture that
 * tests the wrong thing.
 */
const PRO_USER = {
    uid: 'dev-pro-user-001',
    handle: 'devpro',
    phoneNumber: '+15555550199',
    displayName: 'Dev Pro User',
    bio: 'Seeded Creator Pro account — use this one to see gated features unlocked.',
    tier: 'creator_pro',
};

// A second person who replies to TEST_USER's prompts — gives the People tab a
// real non-self replier to list / search / filter against (the inbox owner
// never appears in their own People list).
//
// `tier` is not optional even though this fixture never exercises a gate: the
// tier consolidation pass (#870) added the field to `upsertUser` and missed
// this one, so the write went out as `tier: undefined` and Firestore rejected
// the whole document. That took `npm run dev:stack` down at the seed step —
// before any server started — and it stayed down, because CI has been blocked
// on billing since 2026-08-15 and nothing else runs this script.
const SECOND_USER = {
    uid: 'seed-user-jane',
    handle: 'janereplies',
    phoneNumber: '+15555550100',
    displayName: 'Jane Q. Replier',
    bio: 'Long-time listener, first-time caller.',
    tier: 'free',
};

const SEED_AUDIO_URL =
    'https://firebasestorage.googleapis.com/v0/b/demo-vox-pop.firebasestorage.app/o/seed-audio.mp3?alt=media';

const PROMPTS = [
    {
        id: 'seed-prompt-audio',
        title: "What's the worst first-date story you can bear to share?",
        description: 'Keep it short and weird. Bonus points for the recovery arc.',
        audioUrl: SEED_AUDIO_URL,
        waveformPeaks: Array.from({ length: 60 }, (_, i) =>
            0.3 + 0.7 * Math.abs(Math.sin(i * 0.4))
        ),
        replyCount: 0,
    },
    {
        id: 'seed-prompt-text-only',
        title: 'Tell me about the last song that made you cry.',
        description: 'Extra credit if you can still sing it.',
        audioUrl: '',
        replyCount: 0,
    },
    {
        id: 'seed-prompt-replies',
        title: 'One thing you believed at 18 that you now find embarrassing.',
        description: null,
        audioUrl: SEED_AUDIO_URL,
        waveformPeaks: Array.from({ length: 60 }, (_, i) =>
            0.4 + 0.6 * Math.abs(Math.cos(i * 0.3))
        ),
        replyCount: 3,
    },
];

// Each reply carries a `transcription` here purely as the fixture's source
// text. Post Stage 4 of the AI-enrichment split, transcription is NOT a
// canonical `ReplyRecord` field — the read path (hydration + reply search)
// sources it solely from the enrichment doc at
// `enrichments/replies/items/{id}`. So `upsertReplies` writes the canonical
// record WITHOUT transcription, and `upsertReplyEnrichments` lifts it into the
// enrichment namespace. Writing it on the record would be silently stripped on
// read and reply search would match nothing — the bug this fixture once had.
const REPLIES = [
    {
        id: 'seed-reply-1',
        promptId: 'seed-prompt-replies',
        authorId: TEST_USER.uid,
        audioUrl: SEED_AUDIO_URL,
        transcription:
            'I genuinely thought I was going to be a rock star. My acoustic guitar never even made it out of the case after sophomore year.',
        audioDurationSec: 12,
    },
    {
        id: 'seed-reply-2',
        promptId: 'seed-prompt-replies',
        authorId: TEST_USER.uid,
        audioUrl: SEED_AUDIO_URL,
        transcription:
            'I was absolutely convinced pineapple on pizza was a crime. Humbling.',
        audioDurationSec: 8,
    },
    {
        id: 'seed-reply-3',
        promptId: 'seed-prompt-replies',
        authorId: SECOND_USER.uid,
        audioUrl: SEED_AUDIO_URL,
        transcription:
            'At 18 I was certain I would never use algebra again. I now write code for a living.',
        audioDurationSec: 10,
    },
];

// ─── Seed routine ──────────────────────────────────────────────────────────

async function ensureAuthUser(user) {
    try {
        await auth.getUser(user.uid);
    } catch (err) {
        // Only treat "not found" as "create it". Any other error (e.g. the Auth
        // emulator being unreachable) would otherwise be masked by a secondary
        // createUser failure — re-throw so the real cause surfaces.
        if (err?.code !== 'auth/user-not-found') throw err;
        await auth.createUser({
            uid: user.uid,
            phoneNumber: user.phoneNumber,
            displayName: user.displayName,
        });
        console.log(`[seed] created auth user ${user.uid}`);
    }
}

async function upsertHandle(user) {
    await db
        .collection('handles')
        .doc(user.handle)
        .set({ uid: user.uid }, { merge: true });
}

async function upsertUser(user) {
    await db
        .collection('users')
        .doc(user.uid)
        .set(
            {
                id: user.uid,
                handle: user.handle,
                displayName: user.displayName,
                bio: user.bio,
                domain: 'voxpop.com',
                tier: user.tier,
                // Provenance travels with the tier. `setUserTier` (the one real
                // writer, in the BFF) always writes these together; a fixture
                // that sets a bare `tier` would produce a doc shape production
                // never creates.
                ...(user.tier === 'free'
                    ? { tierSource: 'default' }
                    : {
                          tierSource: 'manual_grant',
                          tierGrantedAt: admin.firestore.Timestamp.now(),
                          tierGrantedBy: 'seed-dev-data',
                      }),
                status: 'active',
                createdAt: admin.firestore.Timestamp.now(),
            },
            { merge: true }
        );

    // Private PII in subcollection per the existing convention.
    await db
        .collection('users')
        .doc(user.uid)
        .collection('private_data')
        .doc('profile')
        .set({ phoneNumber: user.phoneNumber }, { merge: true });
}

async function upsertPrompts() {
    for (const p of PROMPTS) {
        await db
            .collection('prompts')
            .doc(p.id)
            .set(
                {
                    id: p.id,
                    authorId: TEST_USER.uid,
                    title: p.title,
                    description: p.description,
                    audioUrl: p.audioUrl,
                    status: 'live',
                    visibility: 'public',
                    createdAt: admin.firestore.Timestamp.now(),
                    ...(p.waveformPeaks ? { waveformPeaks: p.waveformPeaks } : {}),
                    replyCount: p.replyCount,
                    likeCount: 0,
                },
                { merge: true }
            );
    }
}

async function upsertReplies() {
    for (const r of REPLIES) {
        await db
            .collection('replies')
            .doc(r.id)
            .set(
                {
                    id: r.id,
                    promptId: r.promptId,
                    authorId: r.authorId,
                    audioUrl: r.audioUrl,
                    // NOTE: transcription is intentionally omitted here — it lives
                    // on the enrichment doc (see upsertReplyEnrichments). audioDurationSec
                    // stays canonical (ffmpeg output, not AI; the hydrator reads
                    // `duration` from the record).
                    audioDurationSec: r.audioDurationSec,
                    status: 'live',
                    isRead: false,
                    createdAt: admin.firestore.Timestamp.now(),
                },
                { merge: true }
            );
    }
}

// Lift each reply's transcription into the enrichment namespace at
// `enrichments/replies/items/{id}` — the sole read source post Stage 4 of the
// AI-enrichment split (see packages/core/services/hydration.ts + the reply
// search service). `aiStatus: 'complete'` keeps the UI from rendering the
// "Transcription pending…" placeholder. Shape matches `ReplyEnrichmentRecordSchema`
// in packages/shared/types/records.ts.
async function upsertReplyEnrichments() {
    for (const r of REPLIES) {
        await db
            .collection('enrichments')
            .doc('replies')
            .collection('items')
            .doc(r.id)
            .set(
                {
                    id: r.id,
                    transcription: r.transcription,
                    aiStatus: 'complete',
                },
                { merge: true }
            );
    }
}

async function main() {
    console.log(`[seed] target project: ${PROJECT_ID}`);
    console.log(`[seed] firestore emulator: ${process.env.FIRESTORE_EMULATOR_HOST}`);
    console.log(`[seed] auth emulator: ${process.env.FIREBASE_AUTH_EMULATOR_HOST}`);

    for (const user of [TEST_USER, SECOND_USER, PRO_USER]) {
        await ensureAuthUser(user);
        await upsertHandle(user);
        await upsertUser(user);
    }
    await upsertPrompts();
    await upsertReplies();
    await upsertReplyEnrichments();

    console.log('[seed] done — try:');
    console.log(`       /@${TEST_USER.handle}`);
    for (const p of PROMPTS) {
        console.log(`       /@${TEST_USER.handle}/${p.id}`);
    }
    console.log('[seed] gate testing:');
    console.log(`       ${TEST_USER.uid}  tier=free        → gates closed, upsells render`);
    console.log(`       ${PRO_USER.uid}   tier=creator_pro → gates open`);
    console.log('       switch between them at /dev-login');
}

main().catch((err) => {
    console.error('[seed] failed:', err);
    process.exit(1);
});
