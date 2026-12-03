import type { APIRoute } from 'astro';
import logger from '@vox-pop/bff-client/logger';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';

export const prerender = false;

const sanitize = (val: unknown, maxLen = 500): string => {
  if (typeof val !== 'string') return '';
  return val.slice(0, maxLen).replace(/[\r\n]/g, ' ');
};

export const POST: APIRoute = async ({ request }) => {
  const rateLimitResult = await rateLimit(request, RATE_LIMITS.write);
  if (rateLimitResult) return rateLimitResult;
  try {
    const body = await request.json();
    const report = body['csp-report'] || body;

    if (typeof report === 'object' && report !== null) {
      logger.warn({
        blockedUri: sanitize(report['blocked-uri']),
        violatedDirective: sanitize(report['violated-directive']),
        documentUri: sanitize(report['document-uri']),
        sourceFile: sanitize(report['source-file']),
        lineNumber: typeof report['line-number'] === 'number' ? report['line-number'] : undefined,
      }, '[CSP Violation]');
    }
  } catch {
    // Ignore malformed reports
  }

  return new Response(null, { status: 204 });
};
