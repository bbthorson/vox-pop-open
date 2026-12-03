import React from 'react';
import { requireProfile } from '@/lib/auth/require-profile';
import NewPromptContainer from '@/components/features/prompt/NewPromptContainer';
import FocusCard from '@/components/layout/FocusCard';

export default async function NewPromptPage() {
  await requireProfile();

  return (
    <FocusCard>
      <NewPromptContainer />
    </FocusCard>
  );
}
