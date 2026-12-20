import { closeNeonPool, isNeonConfigured } from '../src/lib/neon.js';
import {
    ensureDevUser,
    setBlueskyIdentity,
    updateUserProfile,
    setUserTier,
    replyAppEnrichmentService,
    setPromptStatus,
    incrementPromptReplyCount,
    getPromptAppState,
    recordPersonReply,
    listPeople,
} from '../src/lib/ports/bindings.js';
import { loadMigrations } from '../migrations/load.js';
import { getPool } from '../src/lib/neon.js';

/**
 * Seed the local development database.
 *
 * ```bash
 * DATABASE_URL='pglite://./.pglite/dev' npm run seed:dev -w @vox-pop/api
 * ```
 *
 * Run by `npm run dev:stack` before any server starts. Idempotent — every write
 * below is an upsert, so re-running is how you repair a database you poked at.
 *
 * ## What replaced what
 *
 * This supersedes `apps/web/src/scripts/seed-dev-data.mjs`, which wrote
 * Firestore and Firebase Auth. It could not simply be pointed elsewhere,
 * because roughly half of what it wrote is no longer this service's to hold:
 *
 *   - **Prompts and replies are gone from here.** They are Antiphony's, and
 *     `npm run dev:stack` sets `VOXPOP_ANTIPHONY_STUB=true`, so
 *     `lib/antiphony-stub.ts` serves them from memory. The old seed wrote
 *     `prompts/` and `replies/` documents that the BFF stopped reading when
 *     Stream 4 E2 moved the canonical store upstream — they were already dead
 *     weight before this migration touched them.
 *   - **Auth records are gone.** There is no Firebase Auth; `users` *is* the
 *     directory now (`adapters/outbound/postgres/user-auth.ts`).
 *
 * What is genuinely ours, and therefore still seeded: the three user profiles,
 * their handles, their tiers, and the reply **enrichments** — transcripts and
 * `aiStatus` — which the composed read falls back to when Antiphony has not
 * transcribed. The ids below are keyed to `lib/antiphony-stub.ts`'s fixtures
 * (`seed-prompt-*`, `seed-reply-*`, `dev-test-user-001`, `seed-user-jane`).
 * **That alignment is load-bearing: change one side, change the other.**
 */

interface SeedUser {
    uid: string;
    handle: string;
    displayName: string;
    bio: string;
    tier: 'free' | 'creator_pro';
    /**
     * The atproto identity a creator signs in with. Public URLs name it
     * (`/@devtester.test`) since 2026-12-20, so a creator fixture without one
     * has no public page and no embed. The DIDs are the ones
     * `apps/web/src/app/api/auth/dev-login/route.ts` writes, which it leaves
     * alone once set; `.test` is the TLD atproto keeps for development.
     */
    atproto?: { handle: string; did: string };
}

/**
 * Deliberately `free`: this is the account `/dev-login` lands on by default, so
 * the default local experience is the one most users have — every paid gate
 * closed, every upsell visible. A pro-by-default fixture is how an upsell
 * regression ships unnoticed.
 */
const TEST_USER: SeedUser = {
    uid: 'dev-test-user-001',
    handle: 'devtester',
    atproto: { handle: 'devtester.test', did: 'did:plc:devadmin00000000000000000' },
    displayName: 'Dev Test User',
    bio: 'Audio-first conversations with listeners. Seeded for local dev and Playwright.',
    tier: 'free',
};

/**
 * A paid account, so the standard gate test pair — free → upsell,
 * `creator_pro` → feature — is runnable at all. Before this fixture existed the
 * "pro" half of every gate test had no way to be set up.
 */
const PRO_USER: SeedUser = {
    uid: 'dev-pro-user-001',
    handle: 'devpro',
    atproto: { handle: 'devpro.test', did: 'did:plc:devpro0000000000000000000' },
    displayName: 'Dev Pro User',
    bio: 'Seeded Creator Pro account — use this one to see gated features unlocked.',
    tier: 'creator_pro',
};

/**
 * A second person who replies to TEST_USER's prompts, so the People tab has a
 * real non-self replier to list, search and filter against — the inbox owner
 * never appears in their own People list.
 */
const SECOND_USER: SeedUser = {
    uid: 'seed-user-jane',
    handle: 'janereplies',
    displayName: 'Jane Q. Replier',
    bio: 'Long-time listener, first-time caller.',
    tier: 'free',
};

const USERS = [TEST_USER, PRO_USER, SECOND_USER];

/**
 * Transcripts for the stub's three replies.
 *
 * `aiStatus: 'complete'` matters: without it the inbox renders
 * "Transcription pending…" forever, because nothing in a local stack ever runs
 * the enrichment sweep to completion.
 */
const REPLY_ENRICHMENTS = [
    {
        postId: 'seed-reply-1',
        transcription:
            'I genuinely thought I was going to be a rock star. My acoustic guitar never even made it out of the case after sophomore year.',
        sentiment: 'Positive' as const,
        engagementScore: 7,
    },
    {
        postId: 'seed-reply-2',
        transcription: 'I was absolutely convinced pineapple on pizza was a crime. Humbling.',
        sentiment: 'Neutral' as const,
        engagementScore: 5,
    },
    {
        postId: 'seed-reply-3',
        transcription:
            'At 18 I was certain I would never use algebra again. I now write code for a living.',
        sentiment: 'Positive' as const,
        engagementScore: 8,
    },
];

/**
 * The People rollup the stub's replies imply: Jane wrote `seed-reply-3` on the
 * test user's prompt (`apps/vox-pop-api/src/lib/antiphony-stub.ts`). The other
 * two seed replies are the owner's own, and an owner is never in their own list.
 *
 * Without this the People tab was empty in every local stack, because the
 * rollup is only written by the reply-creation path, which the seed bypasses.
 * The mobile E2E flows need it: the reply detail's sender link renders only for
 * a caller in the rollup.
 */
const PEOPLE_ROLLUPS = [
    {
        ownerUid: 'dev-test-user-001',
        personUid: 'seed-user-jane',
        totalReplies: 1,
        lastReplyAt: new Date('2026-07-13T11:00:00.000Z'),
    },
];

/** Prompt ids the stub serves, and the reply counts app-state should agree with. */
const PROMPT_REPLY_COUNTS: Record<string, number> = {
    'seed-prompt-audio': 0,
    'seed-prompt-text-only': 0,
    'seed-prompt-replies': 3,
};

/**
 * Apply pending migrations first.
 *
 * The old stack got its schema for free — the emulators started empty and
 * Firestore has none. A Postgres dev database does, and the failure when it is
 * missing is a wall of `relation "users" does not exist` from whichever route
 * the browser happened to hit first. Running them here means one command still
 * takes a contributor from nothing to a working stack.
 */
async function migrate(): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                filename    text PRIMARY KEY,
                applied_at  timestamptz NOT NULL DEFAULT now()
            )
        `);
        const { rows } = await client.query('SELECT filename FROM schema_migrations');
        const applied = new Set(rows.map((r) => (r as { filename: string }).filename));

        for (const migration of loadMigrations()) {
            if (applied.has(migration.filename)) continue;
            await client.query(migration.sql);
            await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [
                migration.filename,
            ]);
            console.log(`[seed] applied ${migration.filename}`);
        }
    } finally {
        client.release();
    }
}

async function seedUser(user: SeedUser): Promise<void> {
    // `ensureDevUser` is the same call `/dev-login` and the Playwright
    // `e2e-login` make through `POST /api/v1/system/dev/users`, so a seeded
    // fixture and a signed-in one are the same row, written the same way.
    await ensureDevUser({ uid: user.uid, handle: user.handle, displayName: user.displayName });

    await updateUserProfile(user.uid, { displayName: user.displayName, bio: user.bio });
    if (user.atproto) await setBlueskyIdentity(user.uid, user.atproto);

    // Provenance travels with the tier — `setUserTier` is the one real writer,
    // and it always writes them together. A fixture setting a bare `tier` would
    // produce a row shape production never creates.
    if (user.tier === 'creator_pro') {
        await setUserTier(user.uid, 'creator_pro', 'manual_grant', 'seed-dev');
    }
}

async function main(): Promise<void> {
    if (!isNeonConfigured()) {
        throw new Error(
            'DATABASE_URL is not set. `npm run dev:stack` exports a pglite:// one; to seed a Neon ' +
                'branch instead, export it yourself.',
        );
    }

    console.log(`[seed] target: ${process.env.DATABASE_URL?.split('@').pop() ?? 'unknown'}`);

    await migrate();

    for (const user of USERS) {
        await seedUser(user);
    }
    console.log(`[seed] ${USERS.length} users`);

    for (const enrichment of REPLY_ENRICHMENTS) {
        const { postId, ...patch } = enrichment;
        await replyAppEnrichmentService.update(postId, { ...patch, aiStatus: 'complete' });
    }
    console.log(`[seed] ${REPLY_ENRICHMENTS.length} reply enrichments`);

    for (const [postId, replyCount] of Object.entries(PROMPT_REPLY_COUNTS)) {
        await setPromptStatus(postId, 'live');

        // There is no `setReplyCount` on the port: the only writer in production
        // is the increment the reply-creation path calls, and adding a setter
        // that exists solely for fixtures would be a write shape nothing else
        // makes. So the seed counts UP TO the target from wherever the row
        // already is — which is also what keeps a re-run idempotent rather than
        // doubling every count.
        const { replyCount: current } = await getPromptAppState(postId);
        for (let i = current; i < replyCount; i++) {
            await incrementPromptReplyCount(postId);
        }
    }
    console.log(`[seed] ${Object.keys(PROMPT_REPLY_COUNTS).length} prompt app-states`);

    // Counted up to the target through the production write, for the same
    // reasons as the reply counts above: no fixture-only setter, and a re-run
    // stays idempotent.
    for (const { ownerUid, personUid, totalReplies, lastReplyAt } of PEOPLE_ROLLUPS) {
        const existing = (await listPeople(ownerUid)).find((row) => row.personUid === personUid);
        for (let i = existing?.totalReplies ?? 0; i < totalReplies; i++) {
            await recordPersonReply({ ownerUid, personUid, at: lastReplyAt });
        }
    }
    console.log(`[seed] ${PEOPLE_ROLLUPS.length} people rollups`);

    console.log('[seed] done — try:');
    console.log(`       /@${TEST_USER.atproto?.handle ?? TEST_USER.handle}`);
    for (const postId of Object.keys(PROMPT_REPLY_COUNTS)) {
        console.log(`       /@${TEST_USER.atproto?.handle ?? TEST_USER.handle}/${postId}`);
    }
    console.log('[seed] gate testing, switchable at /dev-login:');
    console.log(`       ${TEST_USER.uid}  tier=free        → gates closed, upsells render`);
    console.log(`       ${PRO_USER.uid}   tier=creator_pro → gates open`);

    await closeNeonPool();
}

main().catch(async (err) => {
    console.error('[seed] failed:', err);
    await closeNeonPool();
    process.exit(1);
});
