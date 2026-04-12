import { Suspense } from 'react';
import LoginCard from '@/components/features/user/LoginCard';
import FocusCard from '@/components/layout/FocusCard';

export default function LoginPage() {
  return (
    <>
      <a href="#main-content" className="sr-only focus:not-sr-only absolute left-2 top-2 z-50 bg-white text-black p-2 rounded shadow">Skip to main content</a>
      <div id="main-content">
        <FocusCard size="compact">
          <Suspense>
            <LoginCard />
          </Suspense>
        </FocusCard>
      </div>
    </>
  );
}
