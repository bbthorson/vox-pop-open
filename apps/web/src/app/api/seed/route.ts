import { NextResponse, NextRequest } from 'next/server';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * Dev/test data seeding endpoint. Restricted to NODE_ENV
 * `development` / `test` via the early-return guard; production builds
 * never reach the firebase-admin dynamic import.
 *
 * PR-F3b stage 5: dynamic firebase-admin imports + devDependencies
 * move means prod bundle ships without the SDK entirely.
 */
export async function GET(request: NextRequest) {
    // SENTINEL: Security Check - Restrict to Development/Test environments
    if (process.env.NODE_ENV !== 'development' && process.env.NODE_ENV !== 'test') {
        return new NextResponse('Not found', { status: 404 });
    }

    // SENTINEL: Security Enhancement - Rate Limit to prevent abuse even in dev
    const rateLimitResult = await rateLimit(request, RATE_LIMITS.auth);
    if (rateLimitResult) return rateLimitResult;

    // Dynamic import — firebase-admin only loaded in dev/test.
    //
    // Seed dates are plain `Date`s rather than `firestore.Timestamp`: the admin
    // SDK stores either as a Timestamp, and this keeps the route from importing
    // firebase-admin directly.
    const { getAdminDb } = await import('@/lib/firebase/admin');

    try {
        const adminDb = getAdminDb();
        const userId = 'dev-test-user-001';
        const handle = 'devtester';
        const testAudio = 'https://www2.cs.uic.edu/~i101/SoundFiles/BabyElephantWalk60.wav';

        // 1. Ensure dev user profile exists
        await adminDb.collection('users').doc(userId).set({
            id: userId,
            handle: handle,
            createdAt: new Date('2026-01-01'),
        }, { merge: true });
        // Store PII in private subcollection only
        await adminDb.collection('users').doc(userId)
            .collection('private_data').doc('profile')
            .set({ phoneNumber: '+15555555555' }, { merge: true });

        // 2. Create replier users
        const repliers = [
            { id: 'replier-1', handle: 'alice_m', phone: '+15550001001' },
            { id: 'replier-2', handle: 'bob_jones', phone: '+15550001002' },
            { id: 'replier-3', handle: 'carol_w', phone: '+15550001003' },
            { id: 'replier-4', handle: 'david_k', phone: null },
        ];
        for (const r of repliers) {
            await adminDb.collection('users').doc(r.id).set({
                id: r.id, handle: r.handle, createdAt: new Date('2026-01-15'),
            }, { merge: true });
            if (r.phone) {
                await adminDb.collection('users').doc(r.id)
                    .collection('private_data').doc('profile')
                    .set({ phoneNumber: r.phone }, { merge: true });
            }
        }

        // 3. Create prompts
        const prompts = [
            { id: 'prompt-1', title: 'What inspired you to start your business?', desc: 'Share your entrepreneurial journey', status: 'live', date: '2026-03-20T10:00:00Z', replyCount: 3 },
            { id: 'prompt-2', title: 'Best advice you ever received?', desc: 'What wisdom changed your path?', status: 'live', date: '2026-03-22T14:00:00Z', replyCount: 2 },
            { id: 'prompt-3', title: 'How do you handle stress?', desc: 'Share your coping strategies', status: 'archived', date: '2026-03-24T09:00:00Z', replyCount: 1 },
        ];
        for (const p of prompts) {
            await adminDb.collection('prompts').doc(p.id).set({
                id: p.id, authorId: userId, title: p.title, description: p.desc,
                audioUrl: testAudio, createdAt: new Date(p.date), status: p.status, replyCount: p.replyCount,
                waveformPeaks: Array.from({ length: 40 }, () => +(Math.random() * 0.7 + 0.15).toFixed(2)),
            });
        }

        // 4. Create replies
        const replies = [
            { id: 'reply-1a', promptId: 'prompt-1', authorId: 'replier-1', date: '2026-03-21T08:00:00Z', text: 'I started my business because I was frustrated with the tools available. I wanted to build something better.', read: true },
            { id: 'reply-1b', promptId: 'prompt-1', authorId: 'replier-2', date: '2026-03-21T12:00:00Z', text: 'My mom was an entrepreneur and I grew up watching her hustle. It just felt natural to follow that path.', read: false },
            { id: 'reply-1c', promptId: 'prompt-1', authorId: 'replier-3', date: '2026-03-22T09:00:00Z', text: 'Honestly? I got laid off and decided to bet on myself. Best decision I ever made.', read: false, notes: 'Great energy - follow up' },
            { id: 'reply-2a', promptId: 'prompt-2', authorId: 'replier-1', date: '2026-03-23T10:00:00Z', text: 'Someone told me: done is better than perfect. Changed how I ship products.', read: true },
            { id: 'reply-2b', promptId: 'prompt-2', authorId: 'replier-4', date: '2026-03-24T15:00:00Z', text: 'Focus on what you can control. Everything else is noise.', read: false },
            { id: 'reply-3a', promptId: 'prompt-3', authorId: 'replier-2', date: '2026-03-25T07:00:00Z', text: 'I go for a walk every morning. Nature resets my mind. Simple but effective.', read: false },
        ];
        for (const r of replies) {
            await adminDb.collection('replies').doc(r.id).set({
                id: r.id, promptId: r.promptId, authorId: r.authorId,
                audioUrl: testAudio, createdAt: new Date(r.date), status: 'live',
                transcription: r.text, isRead: r.read, notes: r.notes || '',
            });
        }

        // 5. Seed CRM data (person-level notes/tags)
        const crmData = [
            { handle: 'alice_m', notes: 'Very engaged listener. Potential podcast guest.', tags: ['VIP', 'Podcast Guest'] },
            { handle: 'bob_jones', notes: 'Reached out about sponsorship.', tags: ['Sponsor', 'Follow Up'] },
            { handle: 'carol_w', notes: '', tags: ['New'] },
        ];
        for (const crm of crmData) {
            await adminDb.collection('users').doc(userId).collection('crm').doc(crm.handle).set({
                notes: crm.notes, tags: crm.tags, lastUpdated: new Date(),
            });
        }

        return NextResponse.json({ success: true, message: `Seeded ${prompts.length} prompts, ${replies.length} replies, and ${crmData.length} CRM records for ${handle}` });
    } catch (error: unknown) {
        console.error("Seeding failed:", error);
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        return NextResponse.json({ success: false, error: errorMessage }, { status: 500 });
    }
}
