import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { rateLimit, RATE_LIMITS, extractClientIp } from '@/lib/api/rate-limit';
import {
    createPendingUpload,
    hashIp,
} from '@/services/pending-uploads';
import { promptService } from '@/services/prompts';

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
const MIN_SIZE = 512; // reject obviously-empty payloads

/**
 * POST /api/v1/audio/upload-pending
 *
 * Anonymous audio upload used by off-domain embeds. Replaces the legacy
 * `POST /api/v1/uploads/pending`. The flow:
 *   1. iframe records audio and POSTs here with `promptId` + `file`.
 *   2. We rate-limit by IP, validate size + MIME + prompt existence,
 *      store the object to `pending/{id}.{ext}`, and write a
 *      `pending_uploads/{id}` doc with a 10-minute TTL.
 *   3. Response: `{ pendingId }`. The iframe redirects its top frame
 *      to `/@{handle}/{promptId}?pending={pendingId}`.
 *   4. The authenticated reply-create endpoint consumes the pending
 *      record and binds it to the now-known author.
 *
 * Abuse surface:
 *   - Unauthenticated, so `RATE_LIMITS.sensitive` (5 / hour / IP).
 *   - Content-type allowlist and size cap mirror the authenticated
 *     upload endpoint; no reason to be more permissive for anonymous.
 *   - `promptId` must resolve to a live prompt; random POSTs fail.
 *   - Pending records are bound to `promptId` at write time — binding
 *     later refuses a reply submission whose `promptId` doesn't match.
 */
export const POST = withErrorHandler(async (req: NextRequest) => {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.sensitive, `pending-upload:${extractClientIp(req)}`);
    if (rateLimitResult) return rateLimitResult;

    let formData: FormData;
    try {
        formData = await req.formData();
    } catch {
        return NextResponse.json(
            { status: 'error', message: 'Invalid multipart body' },
            { status: 400 }
        );
    }

    const file = formData.get('file');
    const promptIdRaw = formData.get('promptId');

    if (!file || !(file instanceof File)) {
        return NextResponse.json(
            { status: 'error', message: 'Missing "file" field' },
            { status: 400 }
        );
    }
    if (typeof promptIdRaw !== 'string' || !promptIdRaw) {
        return NextResponse.json(
            { status: 'error', message: 'Missing "promptId" field' },
            { status: 400 }
        );
    }

    if (file.size > MAX_SIZE) {
        return NextResponse.json(
            { status: 'error', message: 'File too large (max 25MB)' },
            { status: 400 }
        );
    }
    if (file.size < MIN_SIZE) {
        return NextResponse.json(
            { status: 'error', message: 'File too small' },
            { status: 400 }
        );
    }

    const mimeType = file.type || 'audio/mp4';
    if (!ALLOWED_TYPES.has(mimeType)) {
        return NextResponse.json(
            { status: 'error', message: `Unsupported audio type: ${mimeType}` },
            { status: 400 }
        );
    }

    // Bind-at-upload: the pending record is scoped to a specific prompt.
    // We only accept pendings for prompts that actually exist and are live;
    // this collapses the abuse vector where someone POSTs garbage to create
    // dangling pending rows.
    const prompt = await promptService.getPromptData(promptIdRaw);
    if (!prompt || prompt.record.status !== 'live') {
        return NextResponse.json(
            { status: 'error', message: 'Prompt not found or not accepting replies' },
            { status: 404 }
        );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const { pendingId } = await createPendingUpload({
        buffer,
        mimeType,
        promptId: promptIdRaw,
        ipHash: hashIp(extractClientIp(req)),
    });

    return NextResponse.json({ pendingId });
});
