import { NextResponse } from 'next/server';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { buildAtprotoClientMetadata } from '@/lib/atproto/client';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/atproto/client-metadata.json
 * Serves the AT Protocol OAuth client metadata.
 * The PDS fetches this URL to validate the OAuth client during authorization.
 *
 * The body comes from `buildAtprotoClientMetadata` — the same builder the OAuth
 * client is constructed with — so what the PDS validates here cannot drift from
 * what we actually authorize with. It used to be a second hand-written literal,
 * and adding the mobile redirect URI would have silently updated only one.
 *
 * @see https://atproto.com/specs/oauth#client-metadata
 */
export async function GET() {
    const metadata = buildAtprotoClientMetadata(APP_CONFIG.BASE_URL);

    return NextResponse.json(metadata, {
        headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'public, max-age=3600',
        },
    });
}
