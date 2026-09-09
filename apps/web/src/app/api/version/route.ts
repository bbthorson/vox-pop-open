import { NextResponse } from 'next/server';

/**
 * GET /api/version — what commit is this Worker running?
 *
 * The inbox equivalent of the BFF's `/health`, and it exists for the deploy to
 * assert against. Same field names (`sha`, `deployedAt`) so the verification
 * shell in `deploy-workers.yml` is the same three lines as the BFF's and
 * telephony's.
 *
 * ## Why a route and not a static file
 *
 * `deploy-workers.yml` used to verify the inbox by fetching `/login` and
 * checking for a 200. That proved almost nothing, and `wrangler.jsonc` says why
 * in as many words: OpenNext emits prerendered pages into `.open-next/assets`,
 * Workers serves a matching asset before it reaches `main`, "so `/login` and
 * `/robots.txt` are files on disk and never wake the Worker". A deploy that
 * uploaded a broken server bundle would still have served that page.
 *
 * `force-dynamic` is what makes this the opposite: it cannot be prerendered
 * into an asset, so answering it REQUIRES the Worker to boot and run. A 200
 * here means the server entry works; the `sha` means it is the server entry we
 * just built.
 *
 * ## Deliberately unauthenticated, unrated, and dependency-free
 *
 * `middleware.ts` already exempts `/api/` from the session rewrite, so this is
 * reachable signed-out — which it must be, because a deploy verification has no
 * session.
 *
 * It also does NO rate limiting, unlike `/api/client-error`. That is not an
 * oversight: `rateLimit()` calls the BFF, which calls Postgres. An endpoint
 * whose whole job is to report which commit is running must not fail when the
 * database is unreachable — that is exactly when someone is reading it. The
 * response is a few dozen bytes of constants and reveals only the commit of a
 * public deployment, so there is nothing here worth spending a database round
 * trip to protect.
 *
 * ## Where the values come from
 *
 * `--var COMMIT_SHA:… --var BUILD_TIME:…` at deploy time, exactly as the BFF
 * and telephony are stamped — NOT baked into the bundle at build time. So the
 * bundle is identical across redeploys of the same tree, and the stamp cannot
 * drift from the deploy that applied it.
 *
 * Reading them from `process.env` works because Workers auto-populates it from
 * `vars` + secrets when `compatibility_date` is >= 2025-04-01, and this Worker
 * is on 2026-01-14. That is the same mechanism `apps/vox-pop-api/wrangler.jsonc`
 * documents at length; if the date is ever lowered, this returns `dev` and the
 * deploy verification fails loudly rather than silently passing.
 */
export const dynamic = 'force-dynamic';

export function GET() {
    /**
     * A DELIBERATELY RAW BODY, assigned to a variable to say so — that is the
     * escape hatch `vox-pop/require-success-envelope` documents, and the rule
     * correctly flagged the inline form first.
     *
     * The envelope (`{ success, data }`) exists so API clients see one shape.
     * This endpoint has no API client: its consumer is the deploy workflow, and
     * it is the inbox's counterpart to the BFF's and telephony's `/health`,
     * which are unenveloped for the same reason. Matching their field names
     * exactly is what lets ONE assertion — `.github/actions/
     * assert-deployed-version` — verify all five services.
     *
     * Enveloping it would still satisfy the assertion's substring match, so
     * this is not a technical constraint; it is that five liveness endpoints
     * with four shapes between them is the drift worth avoiding.
     */
    const body = {
        ok: true,
        sha: process.env.COMMIT_SHA ?? 'dev',
        deployedAt: process.env.BUILD_TIME ?? null,
    };

    return NextResponse.json(body, {
        headers: {
            // Never let a CDN or browser answer this from cache: a cached
            // response would report the PREVIOUS deploy's commit, which is the
            // one failure this endpoint exists to detect.
            'Cache-Control': 'no-store, must-revalidate',
        },
    });
}
