import { NextResponse } from 'next/server';

/**
 * Standard response-envelope builders for apps/web's same-origin route
 * handlers (the `route.ts` files under `app/api/`) and the bff-client helpers
 * they delegate to (e.g. `session-management.ts`).
 *
 * apps/web's surviving routes (auth + AT Protocol OAuth) historically returned
 * ad-hoc shapes (`{ status: 'success' }`, `{ url }`, `{ token }`, …), which
 * forced bespoke per-route unwrap code on the client and caused the kind of
 * silent field-mismatch bug `unwrapEnvelope` exists to prevent. These builders
 * put apps/web on the SAME contract core-api already enforces:
 *
 *   - Success: `{ success: true, data: T }`
 *   - Failure: `{ success: false, error: { message, code? } }`
 *
 * so `api.postData()` / `unwrapEnvelope()` work uniformly across both origins.
 *
 * Enforcement: the `vox-pop/require-success-envelope` ESLint rule flags any
 * inline `NextResponse.json({ … })` in a route handler that isn't an envelope,
 * steering new routes here. (The rule only inspects inline object literals, so
 * a route that genuinely must return a non-envelope body — e.g. an external
 * spec document — assigns it to a variable first; that's the deliberate
 * escape hatch.)
 */

/** `{ success: true, data }` success envelope. Pass `null` for fire-and-forget. */
export function jsonData<T>(data: T, init?: ResponseInit): NextResponse {
    return NextResponse.json({ success: true, data }, init);
}

/**
 * `{ success: false, error: { message, code? } }` error envelope.
 * `unwrapEnvelope` / the client's `request()` read `error.message`.
 */
export function jsonError(message: string, status: number, code?: string): NextResponse {
    return NextResponse.json(
        { success: false, error: code ? { message, code } : { message } },
        { status },
    );
}
