// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';

import { GET } from './route';

/**
 * The field names here are a CONTRACT, not an implementation detail.
 *
 * `.github/actions/assert-deployed-version` greps the response body for
 * `"sha":"…"` and `"deployedAt":"…"`, and the same two names are asserted
 * against the BFF's and telephony's `/health` and against apps/embed's
 * `version.json`. Renaming either one here would not fail a build, would not
 * fail a typecheck, and would not fail any other test — it would fail the
 * DEPLOY, after merge, on a red run somebody then has to interpret.
 *
 * So this suite exists to make a rename fail here instead.
 */
describe('GET /api/version', () => {
    it('reports the stamped commit and build time under exactly those names', async () => {
        vi.stubEnv('COMMIT_SHA', 'a'.repeat(40));
        vi.stubEnv('BUILD_TIME', '2026-09-09T18:00:00Z');

        const body = await GET().json();

        expect(body).toEqual({
            ok: true,
            sha: 'a'.repeat(40),
            deployedAt: '2026-09-09T18:00:00Z',
        });
    });

    it('serialises in the shape the deploy assertion greps for', async () => {
        vi.stubEnv('COMMIT_SHA', 'b'.repeat(40));
        vi.stubEnv('BUILD_TIME', '2026-09-09T18:00:00Z');

        // The assertion is two greps against the raw body, so assert the raw
        // body — `toEqual` above would still pass if the keys were nested under
        // an envelope, and the greps would still pass too, but a reader should
        // be able to see the exact strings being matched.
        const raw = await GET().text();

        expect(raw).toContain(`"sha":"${'b'.repeat(40)}"`);
        expect(raw).toContain('"deployedAt":"2026-09-09T18:00:00Z"');
    });

    it('reports dev, not a crash, when the stamp is missing', async () => {
        vi.stubEnv('COMMIT_SHA', undefined);
        vi.stubEnv('BUILD_TIME', undefined);

        const body = await GET().json();

        // `dev` is what a local build or an unstamped deploy produces. It must
        // be a valid response rather than an error, because the deploy
        // assertion's job is to notice it and fail — an endpoint that 500s here
        // would be indistinguishable from a Worker that failed to boot.
        expect(body).toEqual({ ok: true, sha: 'dev', deployedAt: null });
    });

    it('forbids caching, so a CDN cannot answer for the previous deploy', () => {
        const res = GET();

        expect(res.headers.get('Cache-Control')).toContain('no-store');
    });
});
