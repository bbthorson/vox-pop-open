import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { AdminChrome } from '@/components/features/admin/AdminChrome';
import { AdminProviders } from '@/components/features/admin/AdminProviders';

/**
 * The `(admin)` route group — the internal operator console
 * (`specs/admin-dashboard.md` § 4).
 *
 * ## This layout is UX, not the security boundary
 *
 * Say it plainly because the opposite assumption is how consoles get breached:
 * **`requireAdmin()` in the BFF is the boundary.** It runs on every
 * `/api/v1/admin/*` request, does not care which origin called it, and is the
 * only thing standing between a caller and admin data.
 *
 * What this layout does is refuse to render a shell it cannot fill. A bypassed
 * layout leaks nothing, because the console is a pure HTTP client of
 * `/api/v1/admin/*` like every other surface in this app — every panel below
 * would render empty.
 *
 * ## Why `notFound()` and not a redirect
 *
 * `getIdentity()` resolves to null when the BFF answers 404, and 404 is what
 * `requireAdmin()` returns to *everyone* who is not an allowlisted admin — a
 * prober must not learn the surface exists (§ 3.5). Answering with a 404 page
 * here keeps that property on the web tier: a signed-in creator poking at
 * `/admin` sees exactly what they would see at `/aslkdj`. A redirect to `/login`
 * would confirm that `/admin` is a real, gated route.
 *
 * ## It is a route group, not a `/dashboard` subtree
 *
 * So it gets its own chrome and never inherits `AppLayout`'s creator navigation
 * (§ 9) — see the `isAdmin` branch in `AppLayout` and in `useLayoutVariant`.
 *
 * ## Where this goes next
 *
 * The console's intended home is `admin.voxpop.audio`, on its own origin, for
 * cookie isolation: `attachSessionCookies` sets host-only cookies (no `domain`
 * attribute), so a distinct hostname gets a genuinely separate cookie jar with
 * no change to how cookies are issued — and the creator dashboard's XSS surface
 * stops being an admin compromise.
 *
 * P4's code is in as of 2026-08-22: `middleware.ts` routes on the hostname and
 * passes `/login` through on it, and the AT Proto OAuth client derives its
 * identity per origin (`resolveAtprotoBaseUrl`). All of it is inert until
 * `ADMIN_HOST` is set, so what is left is operational — attach the Custom
 * Domain to the `vox-pop-inbox` Worker, set the variable, then Cloudflare
 * Access. Until then the console lives at `/admin` on the inbox host, which the
 * spec sanctions explicitly — and which carries that shared-origin risk in the
 * meantime.
 */

export const metadata: Metadata = {
    title: 'Admin',
    // Never index the console, and never let a link out of it leak the referrer.
    robots: { index: false, follow: false },
};

/**
 * Always dynamic. The gate below is per-request and per-operator; a cached
 * render of the admin shell is a render of someone else's authorization.
 */
export const dynamic = 'force-dynamic';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
    // One call serves both jobs — the gate and the banner's actor — so drawing
    // the console costs one round trip rather than two. See `AdminIdentitySchema`.
    const identity = await serverProxy.admin.getIdentity();

    if (!identity) {
        notFound();
    }

    return (
        <AdminProviders>
            <AdminChrome handle={identity.handle} did={identity.did}>
                {children}
            </AdminChrome>
        </AdminProviders>
    );
}
