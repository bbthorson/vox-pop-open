import type { Instrumentation } from 'next';
import { reportError } from 'shared/observability/report-error';

/**
 * Next.js server instrumentation for the public respondent app. `onRequestError`
 * captures uncaught RSC + route-handler errors server-side (with full stacks,
 * before Next reduces them to a client `digest`) and forwards them to GCP Error
 * Reporting via the shared log-based reporter. Client-side errors are reported
 * by `app/error.tsx` POSTing to /api/client-error.
 */
export const onRequestError: Instrumentation.onRequestError = (err, request, context) => {
  reportError(err, {
    source: 'public-server',
    path: request.path,
    method: request.method,
    routeType: context.routeType,
    routePath: context.routePath,
  });
};
