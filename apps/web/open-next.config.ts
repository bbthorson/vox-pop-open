import { defineCloudflareConfig } from '@opennextjs/cloudflare';

/**
 * OpenNext → Cloudflare Workers adapter config for the inbox dashboard.
 *
 * Defaults only, deliberately: no incremental cache, tag cache, or queue
 * bindings. The inbox is fully dynamic and session-scoped and uses no ISR —
 * every route is `ƒ (Dynamic)` apart from `/login`, `/dev-login`, `/robots.txt`
 * and `/_not-found`, which are plain prerendered files served straight off the
 * assets binding without waking the Worker. There is nothing to put in R2/KV.
 *
 * If ISR or `revalidate` ever lands here, this is where the incremental cache
 * binding goes — see https://opennext.js.org/cloudflare/caching. Until then an
 * empty config is the honest description of what this app needs.
 */
export default defineCloudflareConfig();
