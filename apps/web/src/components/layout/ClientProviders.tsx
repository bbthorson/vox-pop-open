import { Toaster } from '../ui/toaster';
import { TooltipProvider } from '../ui/tooltip';
import { FirebaseAuthProvider } from '../auth/FirebaseAuthProvider';
import NotificationManager from '../notifications/NotificationManager';
import { MobileMenuProvider } from './MobileMenuContext';
import ServiceWorkerRegister from '../ServiceWorkerRegister';
import ErrorBoundary from '../ui/error-boundary';
import QueryProvider from '../providers/QueryProvider';

export default function ClientProviders({ children }: { children: React.ReactNode }) {
  return (
    <FirebaseAuthProvider>
      <ServiceWorkerRegister />
      <QueryProvider>
        <TooltipProvider>
          <MobileMenuProvider>
            <NotificationManager />

            <ErrorBoundary>
              {children}
            </ErrorBoundary>
            <Toaster />
          </MobileMenuProvider>
        </TooltipProvider>
      </QueryProvider>
    </FirebaseAuthProvider>
  );
}
