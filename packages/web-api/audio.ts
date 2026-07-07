/**
 * Build a URL to the audio proxy endpoint for a given audio URL.
 *
 * Idempotent — passing an already-proxied URL returns it unchanged.
 * Defends against future call-site bugs where a proxy URL gets passed
 * back through (a manually-built proxy URL was double-wrapped until the
 * Phase 2 cleanup centralized the logic). Mirrors apps/embed.
 *
 * The audio proxy lives on core-api. NEXT_PUBLIC_CORE_API_BASE_URL is inlined
 * at build time by Next.js; in dev without that var set, devs must run core-api
 * locally at the same origin pattern (see apps/web/.env.example).
 *
 * Lives in @vox-pop/web-api (not the creator-dashboard config) so both
 * apps/web (inbox) and apps/public (capture) can share it without importing
 * dashboard-only configs. See specs/apps-public-split.md § Gotcha 7.
 */
export function getAudioProxyUrl(audioUrl: string | null | undefined): string {
    // Shared across packages now (inbox + future apps/public): a nullable/optional
    // audioUrl (e.g. an unset ReplyView field) yields an empty src rather than a
    // runtime TypeError on `.includes()`.
    if (!audioUrl) return '';
    if (audioUrl.includes('/api/v1/audio?url=')) return audioUrl;
    if (audioUrl.includes('GoogleAccessId=') || audioUrl.includes('Signature=')) return audioUrl;
    const base = process.env.NEXT_PUBLIC_CORE_API_BASE_URL?.replace(/\/$/, '') || '';
    return `${base}/api/v1/audio?url=${encodeURIComponent(audioUrl)}`;
}
