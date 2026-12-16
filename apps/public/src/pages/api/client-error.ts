import type { APIRoute } from 'astro';
import { z } from 'zod';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { reportError } from 'shared/observability/report-error';

export const prerender = false;

const ClientErrorSchema = z.object({
  message: z.string().min(1).max(2000),
  stack: z.string().max(10000).optional(),
  digest: z.string().max(200).optional(),
  url: z.string().max(2000).optional(),
});

export const POST: APIRoute = async ({ request }) => {
  const rateLimitResult = await rateLimit(request, RATE_LIMITS.write);
  if (rateLimitResult) return rateLimitResult;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response(
      JSON.stringify({ success: false, error: { message: 'Invalid JSON', code: 'validation_failed' } }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const parsed = ClientErrorSchema.safeParse(body);
  if (!parsed.success) {
    return new Response(
      JSON.stringify({ success: false, error: { message: 'Invalid body', code: 'validation_failed' } }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const { message, stack, digest, url } = parsed.data;
  const err = new Error(message);
  if (stack) err.stack = stack;
  reportError(err, { source: 'public-client', digest, url });

  return new Response(null, { status: 204 });
};
