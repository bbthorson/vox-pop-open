/**
 * The registry of PUBLIC error codes: the `error.code` values a caller of the
 * public API (`openapi.public.json`) can receive, and so may branch on.
 *
 * ── Rules ───────────────────────────────────────────────────────────
 *   - snake_case, always. The two codes an `api` caller met first
 *     (`invalid_api_key`, `audience_not_permitted`) were already snake_case,
 *     and it is what most public APIs expose. The SCREAMING_CASE codes the
 *     public operations used to return (`ACCOUNT_DISABLED`, `RATE_LIMITED`)
 *     were renamed on 2026-10-16 with every first-party caller updated in the
 *     same change; there is no wire alias.
 *   - One HTTP status per code family, listed in `statuses`, so the public
 *     document can type `error.code` per response
 *     (`lib/public-openapi.ts`).
 *   - A code, once published, is a contract: renaming one is a breaking change
 *     to `openapi.public.json`.
 *
 * Scope: the codes the public operations and their middleware return
 * (`specs/drafts/public-api-spec.md`, finding B5 and Phase 1 item 2). Internal
 * routes still emit their own codes, some SCREAMING_CASE; a route joins this
 * registry when it goes public, and `createAppRoute` refuses an
 * `x-voxpop-error-codes` entry that is not listed here.
 */
export const ERROR_CODES = {
    validation_failed: {
        statuses: [400],
        description: 'The request did not match the documented parameters or body. `error.issues` lists each problem.',
    },
    unauthenticated: {
        statuses: [401],
        description: 'No bearer token was sent, or it is invalid or expired.',
    },
    invalid_api_key: {
        statuses: [401],
        description: 'The API key is unknown or has been revoked.',
    },
    audience_not_permitted: {
        statuses: [403],
        description: 'The token is valid but of a kind this operation does not accept.',
    },
    account_disabled: {
        statuses: [403],
        description: 'The account has been disabled.',
    },
    account_deactivated: {
        statuses: [403],
        description: 'The account has been deactivated.',
    },
    forbidden: {
        statuses: [403],
        description: 'The operation is not permitted for the target resource.',
    },
    reply_to_reply_not_supported: {
        statuses: [403],
        description: 'Replying to a reply is not supported; replies must target a prompt.',
    },
    not_found: {
        statuses: [404],
        description: 'The resource does not exist, or the link to it has expired.',
    },
    pending_upload_expired: {
        statuses: [404],
        description: 'The staged pending upload has expired or was staged for a different prompt.',
    },
    conflict: {
        statuses: [409],
        description: 'A request with this idempotency key is already in progress.',
    },
    unprocessable_entity: {
        statuses: [422],
        description: 'The request was well-formed, but no target prompt is available to receive the recording.',
    },
    rate_limited: {
        statuses: [429],
        description: 'Too many requests. Back off and retry.',
    },
    internal_error: {
        statuses: [500],
        description: 'An unexpected server error. Safe to retry with backoff.',
    },
    service_unavailable: {
        statuses: [502, 503],
        description: 'A service this operation depends on is unavailable. Retry with backoff.',
    },
} as const satisfies Record<string, { statuses: readonly number[]; description: string }>;

export type ErrorCode = keyof typeof ERROR_CODES;

export function isErrorCode(value: unknown): value is ErrorCode {
    return typeof value === 'string' && Object.hasOwn(ERROR_CODES, value);
}

/** The registered codes that can accompany `status`, in registry order. */
export function codesForStatus(codes: readonly ErrorCode[], status: number): ErrorCode[] {
    return codes.filter((code) => (ERROR_CODES[code].statuses as readonly number[]).includes(status));
}
