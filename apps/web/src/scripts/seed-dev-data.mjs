/* eslint-disable no-console */
/**
 * Seeds the local Firebase emulator with a known dev fixture so Claude and
 * Playwright can hit real editorial pages end-to-end.
 *
 * Creates / upserts:
 *   - handles/devtester              → { uid: 'dev-test-user-001' }
 *   - users/dev-test-user-001        → populated ProfileView fields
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

// ─── Fixture constants ─────────────────────────────────────────────────────

const TEST_USER = {
    uid: 'dev-test-user-001',
    handle: 'devtester',
    phoneNumber: '+15555555555',
    displayName: 'Dev Test User',
    bio: 'Audio-first conversations with listeners. Seeded for local dev and Playwright.',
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
        replyCount: 2,
    },
];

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
];

// ─── Seed routine ──────────────────────────────────────────────────────────

async function ensureAuthUser() {
    try {
        await auth.getUser(TEST_USER.uid);
    } catch {
        await auth.createUser({
            uid: TEST_USER.uid,
            phoneNumber: TEST_USER.phoneNumber,
            displayName: TEST_USER.displayName,
        });
        console.log(`[seed] created auth user ${TEST_USER.uid}`);
    }
}

async function upsertHandle() {
    await db
        .collection('handles')
        .doc(TEST_USER.handle)
        .set({ uid: TEST_USER.uid }, { merge: true });
}

async function upsertUser() {
    await db
        .collection('users')
        .doc(TEST_USER.uid)
        .set(
            {
                id: TEST_USER.uid,
                handle: TEST_USER.handle,
                displayName: TEST_USER.displayName,
                bio: TEST_USER.bio,
                domain: 'voxpop.com',
                tier: 'free',
                status: 'active',
                createdAt: admin.firestore.Timestamp.now(),
            },
            { merge: true }
        );

    // Private PII in subcollection per the existing convention.
    await db
        .collection('users')
        .doc(TEST_USER.uid)
        .collection('private_data')
        .doc('profile')
        .set({ phoneNumber: TEST_USER.phoneNumber }, { merge: true });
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
                    transcription: r.transcription,
                    audioDurationSec: r.audioDurationSec,
                    status: 'live',
                    isRead: false,
                    createdAt: admin.firestore.Timestamp.now(),
                },
                { merge: true }
            );
    }
}

async function main() {
    console.log(`[seed] target project: ${PROJECT_ID}`);
    console.log(`[seed] firestore emulator: ${process.env.FIRESTORE_EMULATOR_HOST}`);
    console.log(`[seed] auth emulator: ${process.env.FIREBASE_AUTH_EMULATOR_HOST}`);

    await ensureAuthUser();
    await upsertHandle();
    await upsertUser();
    await upsertPrompts();
    await upsertReplies();

    console.log('[seed] done — try:');
    console.log(`       /@${TEST_USER.handle}`);
    for (const p of PROMPTS) {
        console.log(`       /@${TEST_USER.handle}/${p.id}`);
    }
}

main().catch((err) => {
    console.error('[seed] failed:', err);
    process.exit(1);
});
