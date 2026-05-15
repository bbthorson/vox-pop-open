'use client';

import React from 'react';
import { motion } from 'framer-motion';
import { ProfileView, PromptView } from 'shared/types';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { getInitials } from '@/lib/utils/get-initials';
import { jsonLd } from '@/lib/utils/json-ld';
import { APP_CONFIG } from '@/config/app';
import { TIMING } from '@/config/timing';

import { EditorialPromptCard } from '@/components/public/EditorialPromptCard';
import { EditorialDivider } from '@/components/public/EditorialDivider';
import { DotMark } from '@/components/public/dots/DotMark';
import {
    EditorialDisplay,
    EditorialLede,
    EditorialMeta,
    EditorialTitle,
} from '@/components/public/typography';

interface PublicProfileProps {
    user: ProfileView;
    prompts: PromptView[];
}

/**
 * PublicProfile — editorial storefront for a creator.
 *
 * Two-column on ≥md: left rail carries identity (avatar, display name,
 * bio, dot-pair ornament), right column is the prompt list. Mobile
 * collapses to a single centered column.
 *
 * The first prompt renders as a featured EditorialPromptCard to signal
 * the creator's most-recent work; subsequent prompts render as a
 * readable compact list.
 */
export function PublicProfile({ user, prompts }: PublicProfileProps) {
    const displayName = user.displayName || `@${user.handle}`;
    const [featured, ...rest] = prompts;

    return (
        <div className="w-full max-w-editorial mx-auto px-6 py-10 md:py-14">
            {/* Structured data for SEO. Use jsonLd() to escape `<` in user-
                controlled fields (displayName, bio, handle) — JSON.stringify
                alone does not escape `</script>` and would allow XSS. */}
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{
                    __html: jsonLd({
                        '@context': 'https://schema.org',
                        '@type': 'Person',
                        name: displayName,
                        alternateName: user.handle,
                        description: user.bio,
                        image: user.avatarUrl,
                        url: `${APP_CONFIG.BASE_URL}/@${user.handle}`,
                    }),
                }}
            />

            <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-10 md:gap-16">
                {/* Identity rail */}
                <motion.aside
                    className="flex flex-col items-center md:items-start text-center md:text-left gap-5"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.3 }}
                >
                    <div
                        className="rounded-full overflow-hidden border border-rule/60 bg-surface-raised shadow-editorial"
                        style={{ width: 160, height: 160 }}
                    >
                        <Avatar className="h-full w-full">
                            <AvatarImage
                                src={user.avatarUrl || undefined}
                                alt={displayName}
                            />
                            <AvatarFallback className="text-3xl font-heading font-bold text-ink-strong bg-surface-sunken">
                                {getInitials(user.displayName || user.handle)}
                            </AvatarFallback>
                        </Avatar>
                    </div>

                    <div className="flex flex-col gap-2 max-w-prose">
                        <EditorialMeta>@{user.handle}</EditorialMeta>
                        {user.displayName && (
                            <EditorialDisplay as="h1" className="max-w-full">
                                {user.displayName}
                            </EditorialDisplay>
                        )}
                        {user.bio && (
                            <EditorialLede className="mt-2">{user.bio}</EditorialLede>
                        )}
                        {(user.website || (user.links && user.links.length > 0) || user.bluesky) && (
                            <ul className="mt-3 flex flex-col gap-1.5 text-sm">
                                {user.website && (
                                    <li>
                                        <a
                                            href={user.website}
                                            target="_blank"
                                            rel="noopener noreferrer me"
                                            className="text-accent-warm hover:underline underline-offset-2 break-all"
                                        >
                                            {user.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}
                                        </a>
                                    </li>
                                )}
                                {user.links?.map((link) => (
                                    <li key={`${link.label}:${link.url}`}>
                                        <a
                                            href={link.url}
                                            target="_blank"
                                            rel="noopener noreferrer me"
                                            className="text-accent-warm hover:underline underline-offset-2 break-all"
                                        >
                                            {link.label}
                                        </a>
                                    </li>
                                ))}
                                {user.bluesky && (
                                    <li>
                                        <a
                                            href={`https://bsky.app/profile/${user.bluesky.handle}`}
                                            target="_blank"
                                            rel="noopener noreferrer me"
                                            className="text-accent-warm hover:underline underline-offset-2 break-all"
                                        >
                                            @{user.bluesky.handle} on Bluesky
                                        </a>
                                    </li>
                                )}
                            </ul>
                        )}
                    </div>

                    {/* Ornament — DotPair hint echoing the brand */}
                    <div
                        className="mt-2 flex items-center gap-2"
                        aria-hidden="true"
                    >
                        <DotMark
                            variant="filled"
                            tone="primary"
                            size={14}
                            className="shadow-none"
                        />
                        <span className="h-px w-6 bg-rule/60" />
                        <DotMark
                            variant="ring"
                            tone="accent-warm"
                            size={14}
                            className="shadow-none"
                        />
                    </div>
                </motion.aside>

                {/* Prompt stream */}
                <motion.section
                    className="flex flex-col gap-6"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: 0.15, duration: 0.3 }}
                >
                    <div className="flex items-baseline justify-between">
                        <EditorialTitle as="h2">Open lines</EditorialTitle>
                        {prompts.length > 0 && (
                            <EditorialMeta>
                                {prompts.length} {prompts.length === 1 ? 'prompt' : 'prompts'}
                            </EditorialMeta>
                        )}
                    </div>

                    <EditorialDivider
                        ornament={
                            <div className="flex items-center gap-1.5" aria-hidden="true">
                                <DotMark variant="filled" tone="primary" size={6} className="shadow-none" />
                                <DotMark variant="ring" tone="accent-warm" size={6} className="shadow-none" />
                            </div>
                        }
                    />

                    {prompts.length > 0 ? (
                        <div className="flex flex-col gap-6">
                            {featured && (
                                <motion.div
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{
                                        delay: 0.3,
                                        duration: 0.3,
                                    }}
                                >
                                    <EditorialPromptCard
                                        prompt={featured}
                                        handle={user.handle!}
                                        variant="featured"
                                    />
                                </motion.div>
                            )}

                            {rest.map((prompt, index) => (
                                <motion.div
                                    key={prompt.record.id}
                                    initial={{ opacity: 0, y: 6 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{
                                        delay:
                                            0.4 +
                                            index * (TIMING.ANIMATION.STAGGER_STEP / 1000),
                                        duration: 0.25,
                                    }}
                                >
                                    <EditorialPromptCard
                                        prompt={prompt}
                                        handle={user.handle!}
                                        variant="compact"
                                    />
                                </motion.div>
                            ))}
                        </div>
                    ) : (
                        <div className="flex flex-col items-center gap-4 py-12 text-center">
                            <div className="flex items-center gap-2 opacity-60" aria-hidden="true">
                                <DotMark variant="ghost" tone="muted" size={28} className="shadow-none" />
                                <DotMark variant="ghost" tone="muted" size={28} className="shadow-none" />
                            </div>
                            <EditorialTitle as="p">No prompts yet</EditorialTitle>
                            <EditorialLede className="text-ink-muted">
                                @{user.handle} hasn&apos;t opened any lines. Check back soon.
                            </EditorialLede>
                        </div>
                    )}
                </motion.section>
            </div>
        </div>
    );
}
