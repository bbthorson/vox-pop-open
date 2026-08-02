import { Toaster } from '@vox-pop/ui/components/ui/toaster';
import { TooltipProvider } from '@vox-pop/ui/components/ui/tooltip';
import ServiceWorkerRegister from '../ServiceWorkerRegister';
import ErrorBoundary from '@vox-pop/ui/components/ui/error-boundary';
import QueryProvider from '../providers/QueryProvider';
import { MotionProviderMax } from '@vox-pop/embed-ui';

/**
 * Global providers loaded on every route, including anonymous public pages
 * and marketing pages. Deliberately auth-agnostic — anything that imports
 * Firebase or otherwise depends on `useAuth()` lives in
 * `AuthenticatedProviders` (wrapped only by routes that need it).
 *
 * Kept global:
 *  - `ServiceWorkerRegister` — PWA registration is harmless when anonymous.
 *  - `QueryProvider` — React Query (~15kB, auth-independent). The cache is
 *    used by hydration on multiple route groups (public profile, dashboard,
 *    etc.) — sharing one client across the tree avoids tearing.
 *  - `TooltipProvider` — small UI plumbing.
 *  - `ErrorBoundary`, `Toaster` — must work on every page, including 500s.
 *
 * Removed from global (moved to AuthenticatedProviders):
 *  - `FirebaseAuthProvider` — heavy Firebase SDK (~200kB), only needed when
 *    a route actually authenticates. See specs/data-separation.md for the
 *    role/auth axis this split codifies.
 *  - `NotificationManager` — FCM registration depends on a signed-in user.
 */
export default function ClientProviders({ children }: { children: React.ReactNode }) {
    return (
        <>
            <ServiceWorkerRegister />
            <QueryProvider>
                <TooltipProvider>
                    {/* `@vox-pop/embed-ui` renders `m.*`, which needs a
                        LazyMotion ancestor — without one the dots, the
                        recording states and the reply-list ripple render
                        inert. MAX (not the animation subset) because the
                        dashboard panels use `layoutId` shared-element
                        transitions. Mounted globally, above ErrorBoundary, so
                        every route group and every portal is covered. */}
                    <MotionProviderMax>
                        <ErrorBoundary>
                            {children}
                        </ErrorBoundary>
                        <Toaster />
                    </MotionProviderMax>
                </TooltipProvider>
            </QueryProvider>
        </>
    );
}
