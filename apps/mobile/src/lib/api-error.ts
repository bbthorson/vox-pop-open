/**
 * `ApiError` lives in its own leaf module so both `api-client.ts` (which throws
 * it on non-OK responses) and `envelope.ts` (which throws it on malformed
 * envelopes) can import it without importing each other. Previously the two
 * imported across each other — a cycle that, under Metro's CommonJS interop, is
 * a latent footgun if either ever referenced the other at module-eval time.
 *
 * `status` is the HTTP status for transport failures, or 500 for envelope-shape
 * failures (transport already succeeded; the body is wrong).
 *
 * `code` is the envelope's machine-readable `error.code` when the server sent
 * one (`TIER_REQUIRED`, `NO_AUDIO`, …). Branch on it, never on `message`:
 * the message is prose the server is free to reword. apps/web's `ApiError`
 * carries the same field for the same reason.
 */
export class ApiError extends Error {
    status: number;
    code?: string;
    constructor(message: string, status: number, code?: string) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        if (code !== undefined) this.code = code;
    }
}
