'use client';

import React from 'react';
import { ProfileView, PromptView } from 'shared/types';
import { APP_CONFIG } from '@/config/app';
import { TwoDotsAuthProvider } from './TwoDotsAuthContext';
import { TwoDotsLayout } from './TwoDotsLayout';
import { ListenDot } from './ListenDot';
import { ReplyDot } from './ReplyDot';
import { PromptCard } from './PromptCard';

interface PublicPromptProps {
  user: ProfileView;
  prompt: PromptView;
  mode?: string;
}

/**
 * PublicPrompt — Two-dots layout for the public prompt page.
 *
 * The page is the brand: two circles (listen + reply) connected by
 * a line with the prompt info. See CLAUDE.md "Branding: Two Dots".
 *
 * Wraps everything in TwoDotsAuthProvider so ReplyDot can trigger
 * the inline auth gate (dial pad) in the connection area.
 *
 * The @handle and share button live in the header (via PublicPromptHeaderActions),
 * not in this component.
 */
export function PublicPrompt({ user, prompt, mode }: PublicPromptProps) {
  const isEmbed = mode === 'embed';
  const isCard = mode === 'card';

  if (isCard) {
    const promptUrl = `${APP_CONFIG.BASE_URL}/@${user.handle}/${prompt.record.id}`;
    return (
      <PromptCard
        title={prompt.record.title}
        description={prompt.record.description}
        authorName={user.displayName || undefined}
        authorHandle={user.handle || undefined}
        authorAvatarUrl={user.avatarUrl || undefined}
        hasAudio={!!prompt.record.audioUrl}
        promptUrl={promptUrl}
      />
    );
  }

  return (
    <>
      {/* Structured data for SEO */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'Question',
            name: prompt.record.title,
            text: prompt.record.description,
            dateCreated: prompt.record.createdAt,
            author: {
              '@type': 'Person',
              name: user.displayName || user.handle,
              url: `${APP_CONFIG.BASE_URL}/@${user.handle}`,
            },
          }),
        }}
      />

      <TwoDotsAuthProvider>
        <TwoDotsLayout
          title={prompt.record.title}
          description={prompt.record.description}
          isEmbed={isEmbed}
          hasExternalFooter={!isEmbed}
          creatorHandle={user.handle || undefined}
          creatorDisplayName={user.displayName || undefined}
          listenContent={
            prompt.record.audioUrl ? (
              <ListenDot
                audioUrl={prompt.record.audioUrl}
                peaks={prompt.record.waveformPeaks}
              />
            ) : (
              <div className="text-sm text-muted-foreground text-center">
                Text-only prompt
              </div>
            )
          }
          replyContent={
            <ReplyDot
              promptId={prompt.record.id}
              hostName={user.displayName || user.handle || undefined}
              isEmbed={isEmbed}
            />
          }
        />
      </TwoDotsAuthProvider>
    </>
  );
}
