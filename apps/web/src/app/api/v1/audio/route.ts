import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';
import { StorageService } from '@/services/storage';
import { getAdminDb } from '@/lib/firebase/admin';
import logger from '@/lib/logger';

/**
 * GET /api/v1/audio?url={encodedAudioUrl}
 *
 * Audio proxy that generates time-limited signed URLs for stored audio.
 * Validates that the referenced prompt/reply exists and is accessible,
 * then redirects to a signed GCS URL (1-hour expiry).
 *
 * This is Phase 1 of the Signed URL migration (see specs/signed-url-migration.md).
 * Storage rules remain public for backwards compatibility with existing URLs.
 */
async function getHandler(req: NextRequest) {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const audioUrl = req.nextUrl.searchParams.get('url');
    if (!audioUrl) {
        return NextResponse.json(
            { status: 'error', message: 'Missing "url" query parameter' },
            { status: 400 },
        );
    }

    // Extract the GCS object path from the full URL
    const objectPath = StorageService.extractObjectPath(audioUrl);
    if (!objectPath) {
        return NextResponse.json(
            { status: 'error', message: 'Invalid audio URL' },
            { status: 400 },
        );
    }

    // Validate that this path corresponds to known audio content.
    // Accept paths under audio/, prompts/, or replies/ prefixes.
    if (
        !objectPath.startsWith('audio/') &&
        !objectPath.startsWith('prompts/') &&
        !objectPath.startsWith('replies/')
    ) {
        return NextResponse.json(
            { status: 'error', message: 'Forbidden path' },
            { status: 403 },
        );
    }

    // For reply audio, validate the parent prompt is live.
    // Path format: replies/{promptId}/{userId}_{timestamp}.ext
    if (objectPath.startsWith('replies/')) {
        const parts = objectPath.split('/');
        if (parts.length >= 2) {
            const promptId = parts[1];
            try {
                const db = getAdminDb();
                const promptDoc = await db.collection('prompts').doc(promptId).get();
                if (!promptDoc.exists) {
                    return NextResponse.json(
                        { status: 'error', message: 'Not found' },
                        { status: 404 },
                    );
                }
            } catch (err) {
                logger.error('[AudioProxy] Error checking prompt existence', err);
                // Fail open — don't block audio if DB is temporarily unavailable
            }
        }
    }

    try {
        const signedUrl = await StorageService.getSignedUrl(objectPath);

        // Redirect to the signed URL with cache headers.
        // The signed URL is valid for 1 hour, so cache for slightly less.
        return NextResponse.redirect(signedUrl, {
            status: 302,
            headers: {
                'Cache-Control': 'private, max-age=3000',
            },
        });
    } catch (err) {
        logger.error('[AudioProxy] Failed to generate signed URL', { objectPath, error: err });
        return NextResponse.json(
            { status: 'error', message: 'Audio not found' },
            { status: 404 },
        );
    }
}

export const GET = withErrorHandler(getHandler);
