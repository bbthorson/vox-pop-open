import { getApiDocs } from '@/lib/swagger';
import { NextResponse } from 'next/server';

export async function GET() {
    try {
        const spec = await getApiDocs();
        return NextResponse.json(spec);
    } catch (error) {
        console.error('[/api/docs/spec] Failed to load OpenAPI spec:', error);
        return NextResponse.json(
            { error: 'Failed to load API specification' },
            { status: 500 }
        );
    }
}
