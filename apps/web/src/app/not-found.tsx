import Link from 'next/link';
import { Button } from '@vox-pop/ui/components/ui/button';
import type { Metadata } from 'next';

export const metadata: Metadata = {
    title: 'Page Not Found',
};

/**
 * App Router 404 for the dashboard.
 *
 * `public/404.html` carries the same branded treatment, but the App Router
 * never serves it — a `notFound()` call or an unmatched route renders THIS
 * component (or, without it, Next's unstyled default page). The static file
 * is only reachable by hosting-level rewrites, so the two coexist.
 *
 * Rendered inside the root layout, so the app chrome and the Rubik/Arvo font
 * variables are already in scope. The two dots are the brand mark's pair —
 * a filled listen dot and a smaller ring reply dot, unequal with a generous
 * gap (specs/design-system.md § 5: equal dots or a closed gap kill every
 * reading) — and match `public/404.html` and `global-error.tsx`. They carry
 * no audio state, so they are plain elements rather than DotMarks; the ring's
 * stroke is still full-strength coral, never an alpha.
 */
export default function NotFound() {
    return (
        <div className="flex min-h-[50vh] flex-col items-center justify-center p-4 text-center">
            <div className="mb-8 flex items-center gap-6" aria-hidden="true">
                <div className="h-12 w-12 rounded-full bg-primary" />
                <div className="h-10 w-10 rounded-full border-[3px] border-primary" />
            </div>
            <h1 className="font-heading text-2xl font-bold">Page Not Found</h1>
            <p className="mt-1 font-heading text-base text-primary">404</p>
            <p className="mt-5 max-w-sm text-muted-foreground">
                We couldn&apos;t find that page. It might have been moved or doesn&apos;t exist.
            </p>
            <Button asChild className="mt-8">
                <Link href="/">Return Home</Link>
            </Button>
        </div>
    );
}
