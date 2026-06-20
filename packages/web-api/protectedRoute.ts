import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from './withErrorHandler';
import { getAuthenticatedUid, getDecodedAuth, type DecodedAuth } from './auth-helper';
import { verifyOrigin } from './security';
import { rateLimit as rateLimitFn, type RateLimitOptions } from './rate-limit';

interface ProtectedRouteOptions {
  /** Rate limit preset from RATE_LIMITS. Omit to skip rate limiting. */
  rateLimit?: RateLimitOptions;
  /** Use IP instead of UID for rate limit key (default: false). */
  rateLimitByIp?: boolean;
}

interface ProtectedContext<TParams = Record<string, string>> {
  uid: string;
  params: TParams;
}

interface DecodedContext<TParams = Record<string, string>> {
  auth: DecodedAuth;
  uid: string;
  params: TParams;
}

type ProtectedHandler<TParams = Record<string, string>> = (
  req: NextRequest,
  ctx: ProtectedContext<TParams>,
) => Promise<NextResponse> | NextResponse;

type DecodedHandler<TParams = Record<string, string>> = (
  req: NextRequest,
  ctx: DecodedContext<TParams>,
) => Promise<NextResponse> | NextResponse;

/**
 * Higher-order wrapper for authenticated API routes.
 *
 * Applies in order:
 * 1. Error handling (withErrorHandler)
 * 2. CSRF protection (verifyOrigin — auto-skips GET/HEAD/OPTIONS and Bearer requests)
 * 3. Authentication (getAuthenticatedUid)
 * 4. Rate limiting (optional, per-user by default)
 * 5. Param resolution (awaits context.params)
 *
 * Usage:
 *   export const POST = protectedRoute<{ promptId: string }>(async (req, { uid, params }) => {
 *     // params.promptId is resolved, uid is verified
 *   }, { rateLimit: RATE_LIMITS.write });
 */
export function protectedRoute<TParams = Record<string, string>>(
  handler: ProtectedHandler<TParams>,
  options?: ProtectedRouteOptions,
) {
  return withErrorHandler(
    async (req: NextRequest, context: { params: Promise<TParams> }) => {
      const csrfResult = verifyOrigin(req);
      if (csrfResult) return csrfResult;

      const uid = await getAuthenticatedUid(req);
      if (!uid) {
        return NextResponse.json(
          { status: 'error', message: 'Unauthorized' },
          { status: 401 },
        );
      }

      if (options?.rateLimit) {
        const key = options.rateLimitByIp ? undefined : uid;
        const result = await rateLimitFn(req, options.rateLimit, key);
        if (result) return result;
      }

      const params = await context.params as TParams;

      return handler(req, { uid, params });
    },
  );
}

/**
 * Same as protectedRoute but returns decoded auth with org context.
 * Use for routes that need currentOrg or org membership data.
 */
export function protectedRouteWithOrg<TParams = Record<string, string>>(
  handler: DecodedHandler<TParams>,
  options?: ProtectedRouteOptions,
) {
  return withErrorHandler(
    async (req: NextRequest, context: { params: Promise<TParams> }) => {
      const csrfResult = verifyOrigin(req);
      if (csrfResult) return csrfResult;

      const auth = await getDecodedAuth(req);
      if (!auth) {
        return NextResponse.json(
          { status: 'error', message: 'Unauthorized' },
          { status: 401 },
        );
      }

      if (options?.rateLimit) {
        const key = options.rateLimitByIp ? undefined : auth.uid;
        const result = await rateLimitFn(req, options.rateLimit, key);
        if (result) return result;
      }

      const params = await context.params as TParams;

      return handler(req, { auth, uid: auth.uid, params });
    },
  );
}
