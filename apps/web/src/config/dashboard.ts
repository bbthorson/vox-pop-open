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

// `getAudioProxyUrl` is gone (Stream 4 F7 B). Audio URLs arrive from the BFF
// already resolved — Antiphony hydrates `embed.url` to a signed Storage URL —
// so playback sites now use `record.audioUrl` as-is. The core-api proxy the
// helper wrapped retires with core-api.
