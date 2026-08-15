
import { useState, useEffect, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { toast } from 'sonner';
import { getRedirectPath } from '@/lib/navigation';
import type { ProfileView } from 'shared/types/views';
import { ApiError } from '@vox-pop/bff-client/client';

type WizardStep = 'identity' | 'profile';

export function useOnboarding() {
  // Phase C: read auth via the port. `user` here is the canonical
  // `{ uid, phoneNumber }` (the hook only uses `user.uid` + truthiness).
  const authState = useAuthState();
  const user = authState.status === 'signed-in' ? authState.user : null;
  const authenticatedApi = useAuthenticatedApi();
  const router = useRouter();
  const searchParams = useSearchParams();

  const [step, setStep] = useState<WizardStep>('identity');
  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Check if user already has a handle
  useEffect(() => {
    const checkUserHandle = async () => {
      if (!user) return;

      const error = searchParams.get('error');
      if (error === 'invalid_profile') {
        toast.warning("We couldn't load your profile. Complete setup below to get started.");
        return;
      }

      try {
        // `GET /users/me` derives the uid from the verified token and returns a
        // Zod-validated ProfileView, or null when the account exists but isn't
        // onboarded yet — which is the normal state on this page, so a null
        // here simply means "stay on the wizard".
        const userData = await authenticatedApi.getData<ProfileView | null>('/users/me');

        if (userData) {
          const path = getRedirectPath(userData);
          if (path !== '/onboard') {
            router.push(path);
          }
        }
      } catch (err) {
        console.error("Error checking user handle:", err);
      }
    };
    checkUserHandle();
  }, [user, router, searchParams, authenticatedApi]);

  const handleIdentitySubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (handle.length < 3) {
      toast.error("Handle must be at least 3 characters.");
      return;
    }

    setIsSubmitting(true);
    try {
      await authenticatedApi.postData<{ handle: string; domain: string }>('/users/me/handle', { handle });
      setStep('profile');
    } catch (err) {
      if (err instanceof ApiError) {
        toast.error(err.message || 'Failed to claim handle.');
      } else {
        toast.error("Something went wrong. Please try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }, [handle, authenticatedApi]);

  const handleProfileSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      // 1. Save profile
      await authenticatedApi.patchData('/users/me', { displayName, bio });

      // 2. Redirect to dashboard
      router.push('/dashboard');
    } catch (err) {
      if (err instanceof ApiError) {
        toast.error(err.message || "Failed to save profile. Please try again.");
      } else {
        toast.error("Something went wrong.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }, [displayName, bio, router, authenticatedApi]);

  return {
    step,
    setStep,
    handle,
    setHandle,
    displayName,
    setDisplayName,
    bio,
    setBio,
    isSubmitting,
    handleIdentitySubmit,
    handleProfileSubmit,
    user,
    router
  };
}
