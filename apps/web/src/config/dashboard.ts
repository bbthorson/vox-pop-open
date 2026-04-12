export const DASHBOARD_CONFIG = {
    FILTERS: [
        { value: 'all', label: 'All' },
        { value: 'open', label: 'Open' },
        { value: 'responded', label: 'Responded' },
    ] as const,
} as const;

export type FilterType = typeof DASHBOARD_CONFIG.FILTERS[number]['value'];
