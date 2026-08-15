import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonError } from '@vox-pop/bff-client/route-envelope';
import { reportError } from 'shared/observability/report-error';

/**
 * POST /api/client-error
 *
 * Sink for browser-side errors caught by the React error boundaries
 * (`error.tsx` / `global-error.tsx`). The boundary POSTs the error here and we
 * forward it to GCP Error Reporting server-side via the shared log-based
 * reporter — browsers can't write to Cloud Logging directly.
 *
 * Rate-limited (read preset) and size-capped via the Zod schema so it can't be
 * used as a log-spam amplifier. Returns 204 with no body; reporting is
 * best-effort and the client ignores the response.
 */
const ClientErrorSchema = z.object({
  message: z.string().min(1).max(2000),
  stack: z.string().max(10000).optional(),
  digest: z.string().max(200).optional(),
  url: z.string().max(2000).optional(),
});

export async function POST(req: NextRequest) {
  const limited = await rateLimit(req, RATE_LIMITS.read);
  if (limited) return limited;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('Invalid JSON', 400);
  }

  const parsed = ClientErrorSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('Invalid body', 400);
  }

  const { message, stack, digest, url } = parsed.data;
  const err = new Error(message);
  if (stack) err.stack = stack;
  reportError(err, { source: 'web-client', digest, url });

  return new NextResponse(null, { status: 204 });
}
