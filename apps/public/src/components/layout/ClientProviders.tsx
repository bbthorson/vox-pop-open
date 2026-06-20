import { Toaster } from '@vox-pop/ui/components/ui/toaster';
import { TooltipProvider } from '@vox-pop/ui/components/ui/tooltip';
import ErrorBoundary from '@vox-pop/ui/components/ui/error-boundary';
import QueryProvider from '@/components/providers/QueryProvider';

/**
 * Global providers for the public capture surface, loaded on every route.
 * Deliberately lightweight and auth-agnostic (see specs/apps-public-split.md
 * § Gotcha 6): a dedicated copy rather than a share of apps/web's
 * ClientProviders, which pulls dashboard-only plumbing (MobileMenuProvider,
 * ServiceWorkerRegister, NotificationManager).
 *
 * Anything Firebase-dependent (the responder phone-OTP flow) lives in
 * AuthenticatedProviders, wrapped ONLY by the prompt route — so anonymous
 * profile views never pay the Firebase SDK cost.
 */
export default function ClientProviders({ children }: { children: React.ReactNode }) {
    return (
        <QueryProvider>
            <TooltipProvider>
                <ErrorBoundary>
                    {children}
                </ErrorBoundary>
                <Toaster />
            </TooltipProvider>
        </QueryProvider>
    );
}
