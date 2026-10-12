import { request, type FullConfig } from '@playwright/test';

/**
 * Compile every route the specs visit before any spec runs.
 *
 * `next dev` compiles a route on its first request, which takes seconds on a
 * cold runner, and can answer the first client navigation to a route with a
 * full document reload once it has. A spec that clicks during either of those
 * loses the click — so without this, whichever spec happened to reach a route
 * first was the flaky one. Requesting each route once here, signed in, moves
 * that cost out of the tests.
 *
 * Runs after `webServer` is up (Playwright starts servers before global setup).
 */
const ROUTES = ['/', '/login', '/onboard', '/people', '/settings', '/settings/profile', '/prompts/new'];

export default async function globalSetup(config: FullConfig): Promise<void> {
    const baseURL = config.projects[0]?.use.baseURL ?? 'http://localhost:3000';
    const ctx = await request.newContext({ baseURL });
    try {
        const login = await ctx.post('/api/auth/dev-login');
        if (!login.ok()) {
            throw new Error(`warm-up dev-login failed (${login.status()}): ${await login.text()}`);
        }
        for (const route of ROUTES) {
            // Redirects (e.g. /people → /?tab=…) are fine: the point is the compile.
            await ctx.get(route, { timeout: 120_000 });
        }
    } finally {
        await ctx.dispose();
    }
}
