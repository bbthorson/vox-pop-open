import { Hono } from 'hono';
import { readMemoryAvatar } from '../../outbound/memory/avatar-store.js';
import { isUsingEmulator } from '../../../lib/runtime-env.js';

/**
 * Serves avatars out of the in-memory dev store — the read half of
 * `adapters/outbound/memory/avatar-store.ts`.
 *
 * Exists so `npm run dev:stack` can exercise a profile-photo upload without a
 * Cloudflare R2 API token. In production the bytes are in R2 behind a public
 * custom domain and nothing in this service serves an image at all.
 *
 * ## Why it is public, and why that is fine
 *
 * Avatars are world-readable by design — they are rendered as a plain
 * `<img src>` with no credentials, which is the same property that lets the R2
 * bucket be a public custom domain. So there is no auth here either.
 *
 * The gate is on the *environment*, not the caller, and it answers **404**
 * rather than 403: in a deployed service this route should be
 * indistinguishable from one that was never written. Same argument, and the
 * same variable, as `system-dev.ts` — `VOXPOP_USE_EMULATOR` is set by
 * `npm run dev:stack` and by nothing that deploys, which is the property that
 * makes it usable as a hard gate. A `NODE_ENV !== 'production'` check would
 * not be: it unlocks on an unset variable.
 *
 * It is a check rather than a conditional mount because a route that refuses on
 * its own terms cannot be mounted back in by accident.
 *
 * There is no path-traversal concern to guard: the key is a Map lookup, not a
 * filesystem path, and a miss is a 404.
 */

const app = new Hono();

app.get('/:key{.+}', (c) => {
    if (!isUsingEmulator()) return c.notFound();

    const stored = readMemoryAvatar(decodeURIComponent(c.req.param('key')));
    if (!stored) return c.notFound();

    return c.body(stored.bytes, 200, {
        'content-type': stored.mimeType,
        // Deliberately NOT the immutable year the R2 adapter sends. These bytes
        // die with the process, and a dev re-uploading a photo should see it.
        'cache-control': 'no-store',
    });
});

export { app as devAvatarsRoute };
