import { Toaster } from '@vox-pop/ui/components/ui/toaster';
import { TooltipProvider } from '@vox-pop/ui/components/ui/tooltip';
import ErrorBoundary from '@vox-pop/ui/components/ui/error-boundary';
import QueryProvider from '@/components/providers/QueryProvider';
import { MotionProviderMax } from '@vox-pop/embed-ui';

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
                {/* NOTE: this provider does NOT cover the page content.
                    `{children}` arrives through an Astro `<slot />`, and every
                    `client:*` directive mounts its own React root — so the
                    prompt and profile components are sibling islands, not
                    descendants, and React context does not cross that
                    boundary. They each mount their own MotionProviderMax; see
                    the note in components/public/PublicPrompt.tsx.

                    Kept here for this island's own subtree, so anything added
                    alongside Toaster can render `m.*` without tripping over
                    the same gap. */}
                <MotionProviderMax>
                    <ErrorBoundary>
                        {children}
                    </ErrorBoundary>
                    <Toaster />
                </MotionProviderMax>
            </TooltipProvider>
        </QueryProvider>
    );
}
