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

/** Build a URL to the audio proxy endpoint for a given audio URL. */
export function getAudioProxyUrl(audioUrl: string): string {
    return `/api/v1/audio?url=${encodeURIComponent(audioUrl)}`;
}
