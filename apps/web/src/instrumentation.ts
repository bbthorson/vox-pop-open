import type { Instrumentation } from 'next';
import { reportError } from 'shared/observability/report-error';

/**
 * Next.js server instrumentation. `onRequestError` fires for every uncaught
 * error in RSC renders and route handlers — server-side, where the real stack
 * is still attached (Next strips the message to a `digest` before it reaches
 * the client `error.tsx`). We forward it to GCP Error Reporting via the shared
 * log-based reporter. Client-side errors are reported separately by the error
 * boundaries POSTing to /api/client-error.
 */
export const onRequestError: Instrumentation.onRequestError = (err, request, context) => {
  reportError(err, {
    source: 'web-server',
    path: request.path,
    method: request.method,
    routeType: context.routeType,
    routePath: context.routePath,
  });
};
