import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';

/**
 * GET /api/version — what commit is this Worker running?
 *
 * The apps/public counterpart to the BFF's and telephony's `/health`, with the
 * same field names (`sha`, `deployedAt`) so ONE assertion —
 * `.github/actions/assert-deployed-version` — verifies all five services.
 *
 * ## Why `prerender = false` is the whole point
 *
 * This app is `output: 'server'`, but individual routes still prerender when
 * they can — `robots.txt.ts` next door sets `prerender = true` deliberately. A
 * prerendered version endpoint would be a FILE in `dist/`, served by the assets
 * binding without the Worker ever booting, which is exactly the failure the
 * inbox's old `/login` check had: a deploy could ship a broken server entry and
 * still serve it. `false` forces this through the adapter's server entry, so a
 * correct answer here also proves the SSR runtime works.
 *
 * ## Why `cloudflare:workers` and not `Astro.locals.runtime.env`
 *
 * Because that throws. `@astrojs/cloudflare` 14 replaced `locals.runtime.env`
 * with a getter that raises, and does so invisibly — the property is
 * `enumerable: false` and absent from the exported `Runtime` type, so
 * `locals.runtime?.env` typechecks clean, survives the build, and fails on the
 * first request. That is written up at length in `lib/og/render-card.ts`, and
 * `src/cloudflare-workers.d.ts` exists to give this import a type. This follows
 * the two OG routes, which are the established call sites.
 *
 * `process.env` is deliberately NOT used here even though apps/web's equivalent
 * does: that path is proven under OpenNext (`server-proxy-http.ts` reads
 * `VOXPOP_API_BASE_URL` from it in production) and is NOT proven under this
 * adapter. Using the binding the app already uses beats assuming a second
 * mechanism works.
 *
 * ## Deliberately unauthenticated and dependency-free
 *
 * A deploy verification has no session, and an endpoint whose job is to report
 * the running commit must not depend on the BFF or a database — that is exactly
 * when someone is reading it. It returns constants.
 */
export const prerender = false;

/** `env` is `Record<string, unknown>`; narrow without a cast. */
function readString(value: unknown): string | null {
    return typeof value === 'string' && value.length > 0 ? value : null;
}

export const GET: APIRoute = () => {
    const body = {
        ok: true,
        sha: readString(env.COMMIT_SHA) ?? 'dev',
        deployedAt: readString(env.BUILD_TIME),
    };

    return new Response(JSON.stringify(body), {
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            // A cached response would report the PREVIOUS deploy's commit,
            // which is the one thing this endpoint exists to detect.
            'Cache-Control': 'no-store, must-revalidate',
        },
    });
};
