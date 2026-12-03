/**
 * Inline a creator's avatar as a data URI for an OG card.
 *
 * Satori *can* fetch remote images itself, but a fetch it can't resolve
 * (expired signed URL, storage hiccup) throws out of the whole render —
 * costing the entire card for one decorative element. Fetching it here means
 * every failure degrades to `null`, and the cards draw initials for `null`,
 * which is what they show anyway when there's no avatar.
 *
 * Guards, each one a way this used to be able to go wrong:
 *
 * - **https only.** The URL is user-controlled profile data; this runs on the
 *   server, so it must not become a way to make the worker fetch arbitrary
 *   schemes or plaintext hosts.
 * - **A short timeout.** The card is on the unfurl's critical path, and a
 *   crawler that waits too long gives up on the image entirely. A slow avatar
 *   should cost the avatar, not the card.
 * - **A size cap**, enforced while streaming rather than after buffering, so an
 *   enormous file can't be pulled into the isolate's memory first.
 * - **PNG and JPEG only, sniffed from the bytes.** The rasterizer is
 *   resvg-wasm, whose build decodes PNG, JPEG and GIF and nothing else — a WebP
 *   avatar doesn't throw, it renders as an empty circle, which is worse than
 *   initials. Sniffing the magic bytes rather than trusting `Content-Type`
 *   also means an HTML error page served as `image/png` is rejected instead of
 *   being inlined as garbage, and a real PNG served as
 *   `application/octet-stream` (common from object storage) still works.
 */

/** Long enough for a warm R2/CDN read, short enough not to lose the unfurl. */
export const AVATAR_TIMEOUT_MS = 2_000;

/**
 * Generous for an avatar (they're stored small) while bounding what a hostile
 * or misconfigured URL can make the worker hold in memory.
 */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

type ImageMime = 'image/png' | 'image/jpeg';

/** Identify PNG/JPEG from magic bytes; anything else is unrenderable here. */
export function sniffImageMime(bytes: Uint8Array): ImageMime | null {
    if (
        bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
    ) {
        return 'image/png';
    }
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return 'image/jpeg';
    }
    return null;
}

/**
 * Read a body into memory, giving up (null) as soon as it passes `maxBytes`.
 * Checks `Content-Length` first so an honest oversized response is refused
 * without reading a byte of it.
 */
async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array | null> {
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) return null;
    if (!res.body) return null;

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            return null;
        }
        chunks.push(value);
    }

    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}

/**
 * Base64 without Node's Buffer (workerd has `btoa`, not Buffer). Chunked so a
 * large image doesn't blow the argument limit of `String.fromCharCode`.
 */
function toBase64(bytes: Uint8Array): string {
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
}

const ALLOWED_AVATAR_HOSTS = new Set(['avatars.voxpop.audio', 'cdn.bsky.app']);

export interface InlineAvatarOptions {
    /** Injected in tests; the global `fetch` otherwise. */
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    maxBytes?: number;
    /** Override allowed hosts in tests; defaults to Vox Pop and Bluesky avatar CDNs. */
    allowedHosts?: ReadonlySet<string>;
}

/**
 * Fetch `avatarUrl` and return it as a `data:` URI satori can draw, or `null`
 * for anything that can't be — no URL, not https, disallowed host, slow, too big,
 * not a PNG/JPEG, or any error at all. Never throws.
 */
export async function inlineAvatar(
    avatarUrl: string | null | undefined,
    {
        fetchImpl = fetch,
        timeoutMs = AVATAR_TIMEOUT_MS,
        maxBytes = AVATAR_MAX_BYTES,
        allowedHosts = ALLOWED_AVATAR_HOSTS,
    }: InlineAvatarOptions = {},
): Promise<string | null> {
    if (!avatarUrl) return null;

    let url: URL;
    try {
        url = new URL(avatarUrl);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:') return null;
    if (!allowedHosts.has(url.hostname.toLowerCase())) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        // Do not follow arbitrary redirects to avoid SSRF against internal or
        // unallowlisted hosts.
        const res = await fetchImpl(url.href, { signal: controller.signal, redirect: 'manual' });
        if (!res.ok) return null;
        if (res.url) {
            const finalUrl = new URL(res.url);
            if (finalUrl.protocol !== 'https:' || !allowedHosts.has(finalUrl.hostname.toLowerCase())) {
                return null;
            }
        }

        const bytes = await readCapped(res, maxBytes);
        if (!bytes) return null;

        const mime = sniffImageMime(bytes);
        if (!mime) return null;

        return `data:${mime};base64,${toBase64(bytes)}`;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}
