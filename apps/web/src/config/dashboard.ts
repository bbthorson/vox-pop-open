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

// `getAudioProxyUrl` moved to @vox-pop/web-api/audio (shared by inbox + the
// future apps/public capture surface — see specs/apps-public-split.md § Gotcha
// 7). Re-exported here so existing dashboard call sites stay unchanged.
export { getAudioProxyUrl } from '@vox-pop/web-api/audio';
