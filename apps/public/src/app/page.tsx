import { redirect } from 'next/navigation';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

/**
 * Root of the public capture surface.
 *
 * This app is entered at `/@handle` or `/@handle/promptId` — there is no index
 * to show, because `prompts.` has no content of its own. But "no page at all"
 * was actively worse than a redirect: `/` is referenced by `robots.ts`
 * (`allow: '/'`), by `manifest.json`'s `start_url`, and by anyone who trims a
 * shared link back to the bare host — and every one of those hit a 404.
 *
 * So: send them to the product's front door. `redirect()` accepts absolute
 * URLs, and this is a different origin (the marketing apex), so it's a real
 * HTTP redirect rather than a client-side route change.
 */
export default function PublicRoot() {
  redirect(APP_CONFIG.MARKETING_URL);
}
