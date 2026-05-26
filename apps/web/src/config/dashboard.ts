export const DASHBOARD_CONFIG = {
    FILTERS: [
        { value: 'all', label: 'All' },
        { value: 'open', label: 'Open' },
        { value: 'responded', label: 'Responded' },
    ] as const,
    ENGAGEMENT_SCORE: {
        HIGH_THRESHOLD: 7,
        LOW_THRESHOLD: 3,
    },
} as const;

export type FilterType = typeof DASHBOARD_CONFIG.FILTERS[number]['value'];

/**
 * Build a URL to the audio proxy endpoint for a given audio URL.
 *
 * Idempotent — passing an already-proxied URL returns it unchanged.
 * Defends against future call-site bugs where a proxy URL gets passed
 * back through (cf. apps/mobile's `handleShareAudio` history, which
 * was double-wrapping a manually-built proxy URL until the Phase 2
 * cleanup centralized the logic). Mirrors apps/mobile + apps/embed.
 *
 * The audio proxy lives on core-api (apps/web parity removed in the
 * dead-code sweep). NEXT_PUBLIC_CORE_API_BASE_URL is inlined at build
 * time by Next.js; in dev without that var set, devs must run core-api
 * locally at the same origin pattern (see apps/web/.env.example).
 */
export function getAudioProxyUrl(audioUrl: string): string {
    if (audioUrl.includes('/api/v1/audio?url=')) return audioUrl;
    const base = process.env.NEXT_PUBLIC_CORE_API_BASE_URL?.replace(/\/$/, '') || '';
    return `${base}/api/v1/audio?url=${encodeURIComponent(audioUrl)}`;
}
