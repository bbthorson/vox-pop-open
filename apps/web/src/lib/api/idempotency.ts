import { NextRequest } from 'next/server';
import { getAdminDb } from '@/lib/firebase/admin';
import * as admin from 'firebase-admin';

/**
 * Checks and respects Idempotency-Key header.
 * Stores result in Firestore 'idempotency_keys' collection.
 * 
 * Returns:
 * - null: New request, proceed.
 * - Response object: Cached response (already processed).
 * - Throws Error: If key is currently being processed (concurrent).
 */
export async function checkIdempotency(req: NextRequest) {
    const key = req.headers.get('Idempotency-Key');
    if (!key) return null;

    const db = getAdminDb();
    const docRef = db.collection('idempotency_keys').doc(key);

    // Transaction to ensure atomicity
    try {
        return await db.runTransaction(async (t) => {
            const doc = await t.get(docRef);

            if (doc.exists) {
                const data = doc.data();
                // Expired keys: treat as new request
                const createdMs = data?.createdAt?.toMillis?.();
                if (createdMs && Date.now() - createdMs > 24 * 60 * 60 * 1000) {
                    const expiresAt = admin.firestore.Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000);
                    t.set(docRef, {
                        status: 'processing',
                        createdAt: admin.firestore.FieldValue.serverTimestamp(),
                        expiresAt,
                    });
                    return null; // Proceed as new
                }

                if (data?.status === 'processing') {
                    // Concurrent request with same key
                    throw new Error('Request already in progress');
                }

                if (data?.status === 'completed') {
                    return data.response; // Return cached response payload
                }
            } else {
                // Mark as processing
                const expiresAt = admin.firestore.Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000);
                t.set(docRef, {
                    status: 'processing',
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    expiresAt,
                });
                return null; // Proceed
            }
        });
    } catch (e: unknown) {
        if (e instanceof Error && e.message === 'Request already in progress') {
            throw e;
        }
        // If other error, let it bubble or ignore
        throw e;
    }
}

/**
 * Saves the response for an idempotency key.
 */
export async function saveIdempotencyResult(req: NextRequest, responseBody: unknown) {
    const key = req.headers.get('Idempotency-Key');
    if (!key) return;

    const db = getAdminDb();
    await db.collection('idempotency_keys').doc(key).set({
        status: 'completed',
        response: responseBody,
        completedAt: admin.firestore.FieldValue.serverTimestamp(),
        expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000),
    }, { merge: true });
}
