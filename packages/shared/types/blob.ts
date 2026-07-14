import { z } from 'zod';

/**
 * AT Protocol Blob Reference.
 *
 * Represents a reference to a binary blob (audio, image, etc.) stored outside
 * the record itself, addressed by the CID of its bytes.
 *
 * This is the **canonical atproto wire shape** — `ref` is the `{ $link: cid }`
 * envelope a real PDS expects, not a bare string. Antiphony
 * (`POST /api/v1/audio/upload`) hashes the uploaded bytes to a CID, stores them
 * content-addressed, and hands back exactly this object; clients pass it
 * verbatim as the post embed's `audio`. Nothing constructs a `BlobRef` by hand.
 *
 * Historically `ref` was a `string` holding a Firebase Storage URL — the legacy
 * core-api signed it as an object path. That made Antiphony reject every post
 * (`Expected object, received string` at `embed.audio.ref`). Stream 4 F7 E1
 * flipped it; see `specs/stream4-f7-execution.md`.
 */
export const BlobRefSchema = z.object({
    /** Discriminator for AT Protocol type system */
    $type: z.literal('blob'),
    /** Content-addressed link to the blob's bytes (CIDv1, raw, sha2-256). */
    ref: z.object({ $link: z.string().min(1) }),
    /** MIME type of the blob (e.g., 'audio/webm') */
    mimeType: z.string(),
    /** Size of the blob in bytes */
    size: z.number(),
});
export type BlobRef = z.infer<typeof BlobRefSchema>;
