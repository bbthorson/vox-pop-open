import { NextResponse } from 'next/server';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/atproto/client-metadata.json
 * Serves the AT Protocol OAuth client metadata.
 * The PDS fetches this URL to validate the OAuth client during authorization.
 *
 * @see https://atproto.com/specs/oauth#client-metadata
 */
export async function GET() {
    const baseUrl = APP_CONFIG.BASE_URL;

    const metadata = {
        client_id: `${baseUrl}/api/v1/atproto/client-metadata.json`,
        client_name: APP_CONFIG.NAME,
        client_uri: baseUrl,
        redirect_uris: [`${baseUrl}/api/v1/atproto/callback`],
        scope: 'atproto',
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        application_type: 'web',
        dpop_bound_access_tokens: true,
    };

    return NextResponse.json(metadata, {
        headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'public, max-age=3600',
        },
    });
}
