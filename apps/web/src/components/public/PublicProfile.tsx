'use client';

import React from 'react';
import { motion } from 'framer-motion';
import { ProfileView, PromptView } from 'shared/types';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { EmptyState } from '@/components/ui/EmptyState';
import { PromptRow } from '@/components/public/PromptRow';
import { MessageSquare } from 'lucide-react';
import { getInitials } from '@/lib/utils/get-initials';
import { APP_CONFIG } from '@/config/app';
import { TIMING } from '@/config/timing';

interface PublicProfileProps {
  user: ProfileView;
  prompts: PromptView[];
}

/**
 * PublicProfile — "Contact card" layout for the public user profile page.
 *
 * Designed like a phone contact entry: the user's avatar sits at the top
 * as a filled dot (this person exists), and each prompt below is a "line"
 * you can connect on — with a small empty dot on the right edge representing
 * the reply waiting to happen.
 *
 * Tapping a prompt row takes you into the full two-dots conversation view.
 *
 * @see CLAUDE.md "Branding: Two Dots" section
 */
export function PublicProfile({ user, prompts }: PublicProfileProps) {
  return (
    <div className="flex flex-col items-center w-full max-w-sm mx-auto px-4 pt-4 pb-6">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'Person',
            name: user.displayName || user.handle,
            alternateName: user.handle,
            description: user.bio,
            image: user.avatarUrl,
            url: `${APP_CONFIG.BASE_URL}/@${user.handle}`,
          }),
        }}
      />

      {/* Contact Card Header — Avatar as the "filled dot" */}
      <motion.div
        className="flex flex-col items-center pt-6 pb-4"
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
      >
        {/* Avatar dot — large, circular, filled appearance */}
        <div className="w-28 h-28 rounded-full border-2 border-border bg-card shadow-lg flex items-center justify-center overflow-hidden">
          <Avatar className="h-full w-full">
            <AvatarImage
              src={user.avatarUrl || undefined}
              alt={user.displayName || user.handle || 'User'}
            />
            <AvatarFallback className="text-2xl font-bold">
              {getInitials(user.displayName || user.handle)}
            </AvatarFallback>
          </Avatar>
        </div>

        {/* Name + bio (handle is already in the header) */}
        {user.displayName && (
          <h1 className="text-xl font-bold font-heading mt-3 text-center">
            {user.displayName}
          </h1>
        )}
        {user.bio && (
          <p className="text-sm text-muted-foreground text-center mt-1 max-w-[280px] leading-relaxed">
            {user.bio}
          </p>
        )}
      </motion.div>

      {/* Connection line from avatar to prompt list */}
      <motion.div
        className="w-px h-6 bg-border"
        initial={{ scaleY: 0 }}
        animate={{ scaleY: 1 }}
        transition={{ delay: 0.2, duration: 0.3 }}
      />

      {/* Prompt List — "Lines to connect on" */}
      <motion.div
        className="w-full"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 0.3, duration: 0.3 }}
      >
        {prompts.length > 0 ? (
          <div className="space-y-2">
            {prompts.map((prompt, index) => (
              <motion.div
                key={prompt.record.id}
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{
                  delay: 0.4 + index * (TIMING.ANIMATION.STAGGER_STEP / 1000),
                  duration: 0.25,
                }}
              >
                <PromptRow
                  prompt={prompt}
                  handle={user.handle!}
                />
              </motion.div>
            ))}
          </div>
        ) : (
          <div className="py-12">
            <EmptyState
              icon={MessageSquare}
              title="No Active Prompts"
              description={`@${user.handle} hasn't opened any lines yet. Check back later!`}
            />
          </div>
        )}
      </motion.div>

    </div>
  );
}
