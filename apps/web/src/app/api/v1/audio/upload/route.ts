import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { StorageService } from '@/services/storage';
import { randomUUID } from 'crypto';

export const dynamic = 'force-dynamic';

const ALLOWED_TYPES = new Set([
    'audio/m4a',
    'audio/x-m4a',
    'audio/mp4',
    'audio/mpeg',
    'audio/webm',
    'audio/ogg',
    'audio/wav',
]);

const MAX_SIZE = 25 * 1024 * 1024; // 25MB

/**
 * POST /api/v1/audio/upload
 *
 * Authenticated multipart audio upload. Accepts `file` field, returns
 * `{ audioUrl: string }`. Replaces the legacy `POST /api/v1/uploads/audio`.
 */
export const POST = protectedRoute(async (req: NextRequest, { uid }) => {
    const formData = await req.formData();
    const file = formData.get('file');

    if (!file || !(file instanceof File)) {
        return NextResponse.json({ status: 'error', message: 'Missing "file" field' }, { status: 400 });
    }

    if (file.size > MAX_SIZE) {
        return NextResponse.json({ status: 'error', message: 'File too large (max 25MB)' }, { status: 400 });
    }

    const mimeType = file.type || 'audio/mp4';
    if (!ALLOWED_TYPES.has(mimeType)) {
        return NextResponse.json({ status: 'error', message: `Unsupported audio type: ${mimeType}` }, { status: 400 });
    }

    // Determine file extension from mime type
    const extMap: Record<string, string> = {
        'audio/m4a': 'm4a',
        'audio/x-m4a': 'm4a',
        'audio/mp4': 'm4a',
        'audio/mpeg': 'mp3',
        'audio/webm': 'webm',
        'audio/ogg': 'ogg',
        'audio/wav': 'wav',
    };
    const ext = extMap[mimeType] || 'm4a';
    const timestamp = Date.now();
    const path = `audio/${uid}/${timestamp}-${randomUUID()}.${ext}`;

    const buffer = Buffer.from(await file.arrayBuffer());
    const audioUrl = await StorageService.uploadFile(buffer, path, mimeType);

    return NextResponse.json({ audioUrl });
}, { rateLimit: RATE_LIMITS.hourly });
