import { Agent } from '@atproto/api';
import type { PromptRecord } from 'shared/types/records';
import type { BlobRef } from 'shared/types/blob';
import { NSID } from 'shared/nsid';
import { promptRecordToLexicon } from '@antiphony/core/services/atproto-lexicon';
import { getAtprotoOAuthClient } from './client';
import logger from '@vox-pop/web-api/logger';

/**
 * Publishes a prompt to the user's AT Protocol PDS at the
 * `com.voxpop.audio.prompt` lexicon. Returns the resulting `at://` URI.
 *
 * Flow:
 *   1. Restore the user's OAuth session by DID. If absent, the user
 *      isn't connected (or their session expired) — caller should
 *      surface this to the UI; we throw a `NoSessionError`.
 *   2. If the prompt has an `audioUrl`, fetch the bytes, upload them
 *      to the user's PDS via `agent.com.atproto.repo.uploadBlob`,
 *      and inject the resulting CID into a `BlobRef`-augmented copy
 *      of the prompt before transformation.
 *   3. Call `promptRecordToLexicon` to produce the wire-shape record.
 *   4. PUT the record via `agent.com.atproto.repo.putRecord`. Rkey =
 *      the prompt id — stable, URL-safe, and dovetails with the
 *      prompt's local id for cross-system lookups.
 *
 * Failure mode: throws on any step. Callers should treat the prompt-
 * create flow as succeed-local on failure (the prompt persists in
 * Firestore regardless of PDS outcome) and surface the error to the
 * user as a non-blocking warning.
 *
 * **Scope (MVP):** prompts only. Profile publishing uses the same
 * transformer (`profileRecordToLexicon`) but a separate publisher
 * — deferred to a follow-up.
 */

export class AtprotoNoSessionError extends Error {
    constructor(message = 'No AT Protocol session for user') {
        super(message);
        this.name = 'AtprotoNoSessionError';
    }
}

export interface PublishPromptOptions {
    /** The user's AT Protocol DID. Caller looks this up server-side. */
    did: string;
    /** The prompt to publish. Must include `audioUrl` for blob upload. */
    prompt: PromptRecord;
}

export async function publishPromptToAtproto(
    opts: PublishPromptOptions,
): Promise<string> {
    const { did, prompt } = opts;

    const client = getAtprotoOAuthClient();
    const session = await client.restore(did).catch((err) => {
        logger.warn({ did, err: err instanceof Error ? err.message : String(err) },
            '[atproto] session restore failed');
        return null;
    });
    if (!session) {
        throw new AtprotoNoSessionError(`No AT Proto session for ${did}`);
    }

    // `OAuthSession` is a fetch-shaped object; wrap it in an `Agent`
    // to get the XRPC namespace (`com.atproto.repo.*`).
    const agent = new Agent(session);

    // 1. Audio upload (if present). The transformer needs `prompt.audio`
    //    populated with a real CID. The on-disk PromptRecord typically
    //    has `audioUrl` (Firebase Storage signed URL) but no `audio`
    //    blob ref — we fetch + uploadBlob to mint the CID.
    //
    //    Timeout: 30s gives generous headroom for large clips on slow
    //    links but caps the worst case so a hung storage backend
    //    doesn't block the Next.js route handler past the platform
    //    execution limit.
    //
    //    URL handling: `PromptRecord.audioUrl` is schema-enforced as
    //    a full URL (`z.string().url()`), so today every stored value
    //    is absolute. Future audio-routing changes could surface
    //    server-relative paths (e.g. `/api/v1/audio?url=...`) — Node's
    //    `fetch` would TypeError on those. Defense-in-depth: if the
    //    URL starts with `/`, resolve against `CORE_API_BASE_URL`
    //    (where the audio proxy lives).
    let augmentedPrompt: PromptRecord = prompt;
    if (prompt.audioUrl && !prompt.audio) {
        // Detect absolute URLs by the presence of a scheme (RFC 3986).
        // The regex covers `https:`, `http:`, `data:`, `blob:`, etc.;
        // anything else (`/path`, `//host/path`, bare `path`) is
        // treated as relative and resolved via the URL constructor.
        // The constructor handles all three relative forms correctly:
        //   - `/path` + base → base.origin + path
        //   - `//host/path` + base → base.scheme + path
        //   - `path` + base → base.dir + path
        let audioFetchUrl = prompt.audioUrl;
        if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(audioFetchUrl)) {
            const base = process.env.CORE_API_BASE_URL;
            if (!base) {
                throw new Error('CORE_API_BASE_URL must be set to resolve relative audio URLs');
            }
            audioFetchUrl = new URL(audioFetchUrl, base).toString();
        }
        const audioRes = await fetch(audioFetchUrl, {
            signal: AbortSignal.timeout(30_000),
        });
        if (!audioRes.ok) {
            throw new Error(`Failed to fetch prompt audio: ${audioRes.status}`);
        }
        const mimeType = audioRes.headers.get('content-type') ?? 'audio/mp4';
        const audioBytes = new Uint8Array(await audioRes.arrayBuffer());

        // `uploadBlob` accepts a Blob/Uint8Array + `encoding` (MIME).
        // Returns `{ blob: { $type, ref: { $link: cid }, mimeType, size } }`
        // — we lift it back into the PromptRecord shape.
        const uploadResp = await agent.com.atproto.repo.uploadBlob(audioBytes, {
            encoding: mimeType,
        });
        const uploadedBlob = uploadResp.data.blob;
        const blobRef: BlobRef = {
            $type: 'blob',
            ref: uploadedBlob.ref.toString(),
            mimeType: uploadedBlob.mimeType,
            size: uploadedBlob.size,
        };
        augmentedPrompt = { ...prompt, audio: blobRef };
    }

    // 2. Transform to the lexicon wire shape.
    const lexiconRecord = promptRecordToLexicon(augmentedPrompt);

    // 3. PUT the record. Rkey is the prompt id — stable across re-
    //    publishes (idempotent putRecord), URL-safe (Firestore ids are
    //    a subset of valid rkeys), and lets a viewer cross-reference
    //    the local prompt by id.
    const putResp = await agent.com.atproto.repo.putRecord({
        repo: did,
        collection: NSID.Prompt,
        rkey: prompt.id,
        // The lexicon record is a strictly-typed shape; `putRecord`
        // wants `{ [x: string]: unknown }` — spread to satisfy the
        // index signature without losing field-level typing on the
        // construction side.
        record: { ...lexiconRecord },
    });

    const atUri = putResp.data.uri;
    logger.info({ did, promptId: prompt.id, atUri }, '[atproto] prompt published');
    return atUri;
}
