// `FILTERS` (all / open / responded) and the `FilterType` it derived went with
// `DashboardControls`, the only thing that ever read them. The live filter
// vocabulary is `REPLY_VIEW_OPTIONS` in `config/dashboard-controls.ts`, which
// `ReplyFeedPanel` feeds to the `PanelFilter` in its header.
export const DASHBOARD_CONFIG = {
    ENGAGEMENT_SCORE: {
        HIGH_THRESHOLD: 7,
        LOW_THRESHOLD: 3,
    },
} as const;

// `getAudioProxyUrl` is gone (Stream 4 F7 B). Audio URLs arrive from the BFF
// already resolved — Antiphony hydrates `embed.url` to a signed Storage URL —
// so playback sites now use `record.audioUrl` as-is. The core-api proxy the
// helper wrapped retires with core-api.
