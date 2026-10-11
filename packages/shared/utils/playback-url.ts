/**
 * Signed playback URLs.
 *
 * Antiphony serves audio stored in a space (every reply, since each prompt's
 * replies live in its reply space) only from its audio proxy URL plus `exp`
 * (Unix seconds) and `sig`, valid for about an hour. A public prompt's URL
 * carries neither and never expires.
 *
 * A signed URL is a short-lived credential, not an address. Never persist one:
 * re-read the post for a fresh URL instead. These helpers let a caller tell
 * the two kinds apart without knowing how the signature is built.
 */

/** When a signed playback URL stops working, or null for an unsigned (or unparseable) URL. */
export function playbackUrlExpiresAt(url: string): Date | null {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    const exp = parsed.searchParams.get('exp');
    if (!exp || !/^\d{1,12}$/.test(exp) || !parsed.searchParams.get('sig')) return null;
    return new Date(Number(exp) * 1000);
}

/** True when `url` carries a playback signature, so it expires and must not be stored. */
export function isSignedPlaybackUrl(url: string): boolean {
    return playbackUrlExpiresAt(url) !== null;
}
