import type { StagedAudioStore } from '../../../lib/ports/pending-uploads.js';

/**
 * In-process `StagedAudioStore`, for local development only.
 *
 * The staged-bytes port moved to R2, which needs three credentials. Without a
 * fallback, `npm run dev:stack` would require an R2 API token before anyone
 * could exercise the embed-redirect recording flow — a real setup cost for the
 * one store in this service whose contents are worthless after ten minutes.
 *
 * The parked bytes are the ideal candidate for this: written once, read once,
 * deleted immediately, TTL of ten minutes, and never served to anyone. A dev
 * stack is a single process, so a `Map` satisfies every one of those.
 *
 * ## Why it refuses to run in production
 *
 * Because the failure mode is otherwise silent and expensive. A Worker isolate
 * can be recycled between the stage and the bind — they are two separate HTTP
 * requests, seconds to minutes apart — and this store would then report a
 * missing object for a recording the visitor successfully made. They would be
 * told their recording expired, and there would be nothing in the logs to say
 * the store was the reason.
 *
 * The other bindings in this service fall back silently and that is correct for
 * them, because their fallback is *another durable store*. This one's fallback
 * is amnesia, so it is gated at construction instead — see
 * `selectStagedAudioStore` in `lib/ports/bindings.ts`.
 */
export function createMemoryStagedAudioStore(): StagedAudioStore {
    const objects = new Map<string, Uint8Array<ArrayBuffer>>();

    return {
        async save(path: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
            // Copy rather than retain the caller's view: the caller built it
            // from a request body that is free to be reused or detached once the
            // handler returns.
            objects.set(path, new Uint8Array(bytes));
        },

        async read(path: string): Promise<Uint8Array<ArrayBuffer>> {
            const bytes = objects.get(path);
            // Throws on a miss, matching R2 and the port: the caller turns this
            // into "that recording expired", whereas empty bytes would create a
            // silent, empty reply.
            if (!bytes) throw new Error(`[memory] staged audio not found: ${path}`);
            return bytes;
        },

        async delete(path: string): Promise<void> {
            objects.delete(path);
        },
    };
}
