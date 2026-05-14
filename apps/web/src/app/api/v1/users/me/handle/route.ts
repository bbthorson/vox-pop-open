import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase/admin';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { z } from 'zod';
import * as admin from 'firebase-admin';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { APP_CONFIG } from '@/config/app';
import logger from '@/lib/logger';

export const dynamic = 'force-dynamic';

const ClaimHandleSchema = z.object({
    handle: z.string().min(3).max(20).toLowerCase().regex(/^[a-z0-9_]+$/, "Handle must be alphanumeric"),
});

/**
 * POST /api/v1/users/me/handle
 *
 * Claim or re-affirm the authenticated user's handle. Atomic transaction:
 *   - Reserves the `handles/{handle}` doc
 *   - Cross-checks the org-slug namespace
 *   - Updates the user-doc pointer
 *   - Best-effort: ensures default-org membership after commit
 *
 * Replaces `POST /api/v1/handles/claim`.
 */
export const POST = protectedRoute(async (req: NextRequest, { uid }) => {
    const body = await req.json();
    const validation = ClaimHandleSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid handle format', issues: validation.error.issues }, { status: 400 });
    }

    const { handle } = validation.data;
    const adminDb = getAdminDb();
    const handleRef = adminDb.collection('handles').doc(handle);
    const userRef = adminDb.collection('users').doc(uid);

    try {
        await adminDb.runTransaction(async (t) => {
            const handleDoc = await t.get(handleRef);

            if (handleDoc.exists) {
                const handleData = handleDoc.data();
                if (handleData?.uid !== uid) {
                    throw new Error("Handle is already taken");
                }
                // If it's already owned by this user, we just ensure the user record is up to date
            }

            // Cross-validate: ensure no org slug matches this handle
            const orgQuery = await adminDb.collection('organizations').where('slug', '==', handle).limit(1).get();
            if (!orgQuery.empty) {
                throw new Error("Handle is already taken");
            }

            // Reserve Handle
            t.set(handleRef, {
                uid: uid,
                createdAt: admin.firestore.Timestamp.now()
            });

            // Update User Profile
            t.set(userRef, {
                handle,
                domain: APP_CONFIG.DOMAIN,
                updatedAt: admin.firestore.Timestamp.now()
            }, { merge: true });
        });

        // Auto-add user to the default Vox Pop org (fire-and-forget)
        ensureDefaultOrgMembership(uid, adminDb).catch((err) => {
            logger.error(`[handles/claim] Failed to add user ${uid} to default org:`, err);
        });

        return NextResponse.json({
            success: true,
            handle,
            domain: APP_CONFIG.DOMAIN
        });

    } catch (error: unknown) {
        if (error instanceof Error && error.message === "Handle is already taken") {
            return NextResponse.json({ status: 'error', message: 'This handle is taken.' }, { status: 409 });
        }
        throw error; // Let wrapper handle 500s
    }
}, { rateLimit: RATE_LIMITS.write, rateLimitByIp: true });

/**
 * Ensures the default Vox Pop org exists and the user is a member.
 * Creates the org on first call (idempotent). Skips if user is already a member.
 */
async function ensureDefaultOrgMembership(userId: string, db: admin.firestore.Firestore) {
    const orgId = APP_CONFIG.DEFAULT_ORG_ID;
    const orgRef = db.collection('organizations').doc(orgId);
    const memberRef = orgRef.collection('members').doc(userId);

    const memberDoc = await memberRef.get();
    if (memberDoc.exists) return; // Already a member

    // Ensure the default org document exists (idempotent create)
    const orgDoc = await orgRef.get();
    if (!orgDoc.exists) {
        await orgRef.set({
            id: orgId,
            name: APP_CONFIG.DEFAULT_ORG_NAME,
            slug: APP_CONFIG.DEFAULT_ORG_SLUG,
            description: `The default ${APP_CONFIG.NAME} community.`,
            ownerId: 'system',
            createdAt: admin.firestore.Timestamp.now(),
            tier: 'free',
            domainVerified: false,
        });
        logger.info(`[handles/claim] Created default org: ${orgId}`);
    }

    // Add user as member — triggers onOrgMembershipChanged Cloud Function
    await memberRef.set({
        orgId,
        userId,
        role: 'member',
        joinedAt: admin.firestore.Timestamp.now(),
    });
    logger.info(`[handles/claim] Added user ${userId} to default org ${orgId}`);
}
