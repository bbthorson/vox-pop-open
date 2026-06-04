import { Suspense } from 'react';
import LoginCard from '@/components/features/user/LoginCard';
import AuthPageLayout from '@/components/layout/AuthPageLayout';

export default function LoginPage() {
  return (
    <AuthPageLayout size="compact">
      <Suspense>
        <LoginCard />
      </Suspense>
    </AuthPageLayout>
  );
}
