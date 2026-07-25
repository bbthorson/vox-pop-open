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
 * variables are already in scope; the two-dots motif (one filled, one empty =
 * disconnected) matches `public/404.html` and `global-error.tsx`.
 */
export default function NotFound() {
    return (
        <div className="flex min-h-[50vh] flex-col items-center justify-center p-4 text-center">
            <div className="mb-8 flex items-center gap-6" aria-hidden="true">
                <div className="h-12 w-12 rounded-full border-2 border-primary/40 bg-primary/[0.08]" />
                <div className="h-12 w-12 rounded-full border-2 border-border bg-card" />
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
