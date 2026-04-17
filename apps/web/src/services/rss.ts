// Thin re-export shim: RssService lives in `@vox-pop/core/services/rss`
// as of Task E.2. Existing apps/web consumers keep importing from
// `@/services/rss` — this file preserves those import paths without
// duplicating code.
//
// RssService is fully standalone (no Firebase, no peer-service calls),
// so unlike feeds.ts there's no composition layer to add here — the
// `rssService` singleton is exported from core directly.
export {
    RssService,
    rssService,
    type RssSummary,
    type RssItem,
} from '@vox-pop/core/services/rss';
