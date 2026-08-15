import { NextRequest, NextResponse } from 'next/server';
import logger from '@vox-pop/bff-client/logger';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';

// Truncate strings to prevent log injection / storage abuse
const sanitize = (val: unknown, maxLen = 500): string => {
    if (typeof val !== 'string') return '';
    return val.slice(0, maxLen).replace(/[\r\n]/g, ' ');
};

/**
 * POST /api/v1/csp-report
 * Receives Content-Security-Policy violation reports from browsers.
 * Logs them for monitoring — no auth required (browsers send these automatically).
 */
export async function POST(req: NextRequest) {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.burst);
    if (rateLimitResult) return rateLimitResult;

    try {
        const body = await req.json();
        const report = body['csp-report'] || body;

        if (typeof report !== 'object' || report === null) {
            return new NextResponse(null, { status: 204 });
        }

        logger.warn({
            blockedUri: sanitize(report['blocked-uri']),
            violatedDirective: sanitize(report['violated-directive']),
            documentUri: sanitize(report['document-uri']),
            sourceFile: sanitize(report['source-file']),
            lineNumber: typeof report['line-number'] === 'number' ? report['line-number'] : undefined,
        }, '[CSP Violation]');
    } catch {
        // Malformed report — ignore silently
    }

    return new NextResponse(null, { status: 204 });
}
