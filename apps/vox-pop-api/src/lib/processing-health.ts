import type { Context } from 'hono';
import { XRPC_NSID } from 'shared/nsid';
import {
    ProcessingHealthSchema,
    RedriveProcessingResultSchema,
    type ProcessingHealth,
    type RedriveProcessingResult,
} from 'shared/types/processing-health';
import { callAntiphonyXrpc, type XrpcResult } from './antiphony-xrpc.js';

/**
 * The admin console's window onto Antiphony's audio processing
 * (`specs/admin-dashboard.md` § 6.4, upstream `specs/processing-health.md`).
 *
 * Denoise, trim and transcription run upstream, so whether they are working is
 * upstream's to report: these are thin calls over
 * `dev.antiphony.tenant.getProcessingHealth` and `redriveProcessing`, both
 * tenant-level (service token, no acting actor). Nothing is cached. A health
 * read that is stale is wrong exactly when an operator opens it.
 *
 * Failures come back as values with a message written for the operator, not
 * thrown: the route answers 502 with it, and the screen shows it in place of
 * the data rather than a blank page.
 */

export type UpstreamOutcome<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

/** Turn a failed XRPC result into a sentence that says what went wrong upstream. */
function describe<T>(result: Exclude<XrpcResult<T>, { ok: true }>, what: string): UpstreamOutcome<never> {
    switch (result.kind) {
        case 'xrpc':
            // A 4xx from a known error name is the caller's to act on (a wrong
            // post id), so its status passes through; anything else is ours.
            return {
                ok: false,
                status: result.status >= 400 && result.status < 500 ? result.status : 502,
                message: `${what}: ${result.error}${result.message !== result.error ? ` (${result.message})` : ''}`,
            };
        case 'transport':
            return {
                ok: false,
                status: 502,
                message: result.timedOut ? `${what}: Antiphony timed out` : `${what}: ${result.message}`,
            };
        case 'invalid':
            return { ok: false, status: 502, message: `${what}: ${result.message}` };
    }
}

/** Antiphony's processing health for this tenant. */
export async function getProcessingHealth(c: Context | null): Promise<UpstreamOutcome<ProcessingHealth>> {
    const result = await callAntiphonyXrpc(
        c,
        { type: 'query', nsid: XRPC_NSID.GetProcessingHealth },
        ProcessingHealthSchema,
    );
    return result.ok ? { ok: true, data: result.data } : describe(result, 'Processing health is unavailable');
}

/**
 * Put one post's processing back on Antiphony's queue. With `retryFailed`,
 * failed stages are re-run too, which spends again on a billable stage.
 */
export async function redriveProcessing(
    c: Context | null,
    postId: string,
    retryFailed: boolean,
): Promise<UpstreamOutcome<RedriveProcessingResult>> {
    const result = await callAntiphonyXrpc(
        c,
        {
            type: 'procedure',
            nsid: XRPC_NSID.RedriveProcessing,
            input: { id: postId, ...(retryFailed ? { retryFailed: true } : {}) },
        },
        RedriveProcessingResultSchema,
    );
    return result.ok ? { ok: true, data: result.data } : describe(result, 'Redrive failed');
}
