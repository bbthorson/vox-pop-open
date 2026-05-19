'use client';

import React, { useMemo } from 'react';
import { motion } from 'framer-motion';
import { type OrganizationView, type PromptView } from 'shared/types';
import type { RssSummary } from '@vox-pop/core/services/rss';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EpisodeRow } from '@/components/public/EpisodeRow';
import { EditorialDivider } from '@/components/public/EditorialDivider';
import { EditorialPromptCard } from '@/components/public/EditorialPromptCard';
import { DotMark } from '@/components/public/dots/DotMark';
import {
    EditorialDisplay,
    EditorialLede,
    EditorialMeta,
    EditorialTitle,
} from '@/components/public/typography';
import { Globe, Headphones, Mic } from 'lucide-react';
import { getInitials } from '@/lib/utils/get-initials';
import { jsonLd } from '@/lib/utils/json-ld';
import { APP_CONFIG } from '@/config/app';
import { TIMING } from '@/config/timing';

interface OrgPublicProfileProps {
    org: OrganizationView;
    prompts: PromptView[];
    rssSummary: RssSummary | null;
}

/**
 * OrgPublicProfile — editorial storefront for an organization.
 *
 * Two-column layout on ≥md (identity rail + content stream), collapses to
 * single column below. The content stream has three shapes depending on
 * what's published:
 *
 * - Both RSS episodes + VoxPop prompts → tabs (All / Listen / Respond)
 *   with an interleaved chronological "All" feed.
 * - Only episodes → single-column episode list.
 * - Only prompts → single-column `EditorialPromptCard` list (first card
 *   rendered as `featured` variant to match user-profile hierarchy).
 * - Neither → editorial empty state with DotPair ornament.
 *
 * Episode rows (RSS items) intentionally keep their own visual register —
 * they're external podcast content, not VoxPop-native, so it reads as
 * a distinct content type.
 */
export function OrgPublicProfile({ org, prompts, rssSummary }: OrgPublicProfileProps) {
    const { record } = org;
    const episodes = useMemo(() => rssSummary?.items || [], [rssSummary]);
    const hasEpisodes = episodes.length > 0;
    const hasPrompts = prompts.length > 0;
    const showTabs = hasEpisodes && hasPrompts;

    const [featuredPrompt, ...restPrompts] = prompts;

    // Interleaved feed: merge episodes and prompts by date
    const interleavedItems = useMemo(() => {
        const items: Array<
            | { type: 'episode'; date: Date; data: typeof episodes[0] }
            | { type: 'prompt'; date: Date; data: PromptView }
        > = [];

        for (const ep of episodes) {
            items.push({
                type: 'episode',
                date: ep.pubDate ? new Date(ep.pubDate) : new Date(0),
                data: ep,
            });
        }

        for (const p of prompts) {
            items.push({
                type: 'prompt',
                date: new Date(p.record.createdAt),
                data: p,
            });
        }

        return items.sort((a, b) => b.date.getTime() - a.date.getTime());
    }, [episodes, prompts]);

    return (
        <div className="w-full max-w-editorial mx-auto px-6 py-10 md:py-14">
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{
                    __html: jsonLd({
                        '@context': 'https://schema.org',
                        '@type': 'Organization',
                        name: record.name,
                        description: record.description,
                        image: record.avatarUrl,
                        url: `${APP_CONFIG.BASE_URL}/@${record.slug}`,
                        ...(record.websiteUrl && { sameAs: record.websiteUrl }),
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
                                src={record.avatarUrl || undefined}
                                alt={record.name}
                            />
                            <AvatarFallback className="text-3xl font-heading font-bold text-ink-strong bg-surface-sunken">
                                {getInitials(record.name)}
                            </AvatarFallback>
                        </Avatar>
                    </div>

                    <div className="flex flex-col gap-2 max-w-prose">
                        <EditorialMeta>@{record.slug}</EditorialMeta>
                        <EditorialDisplay as="h1" className="max-w-full">
                            {record.name}
                        </EditorialDisplay>
                        {record.description && (
                            <EditorialLede className="mt-2">
                                {record.description}
                            </EditorialLede>
                        )}
                        {record.websiteUrl && (
                            <a
                                href={record.websiteUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="mt-1 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink-strong transition-colors"
                            >
                                <Globe className="h-3.5 w-3.5" />
{record.websiteUrl.replace(/^https?:\/\//, '').split('/')[0]}
                            </a>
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

                {/* Content stream */}
                <motion.section
                    className="flex flex-col gap-6"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: 0.15, duration: 0.3 }}
                >
                    <div className="flex items-baseline justify-between gap-4">
                        <EditorialTitle as="h2">
                            {showTabs ? 'Latest' : hasEpisodes ? 'Episodes' : 'Open lines'}
                        </EditorialTitle>
                        {(hasEpisodes || hasPrompts) && (
                            <EditorialMeta>
                                {hasEpisodes && `${episodes.length} ${episodes.length === 1 ? 'episode' : 'episodes'}`}
                                {hasEpisodes && hasPrompts && ' · '}
                                {hasPrompts && `${prompts.length} ${prompts.length === 1 ? 'prompt' : 'prompts'}`}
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

                    {showTabs ? (
                        <Tabs defaultValue="all" className="w-full">
                            <TabsList className="w-full grid grid-cols-3 mb-6 bg-surface-sunken">
                                <TabsTrigger value="all" className="text-xs data-[state=active]:bg-surface-raised">
                                    All
                                </TabsTrigger>
                                <TabsTrigger value="listen" className="text-xs data-[state=active]:bg-surface-raised">
                                    <Headphones className="w-3 h-3 mr-1" />
                                    Listen
                                </TabsTrigger>
                                <TabsTrigger value="respond" className="text-xs data-[state=active]:bg-surface-raised">
                                    <Mic className="w-3 h-3 mr-1" />
                                    Respond
                                </TabsTrigger>
                            </TabsList>

                            <TabsContent value="all" className="flex flex-col gap-6">
                                {interleavedItems.map((item, index) => (
                                    <motion.div
                                        key={item.type === 'prompt' ? item.data.record.id : `ep-${index}`}
                                        initial={{ opacity: 0, y: 6 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{
                                            delay: 0.3 + index * (TIMING.ANIMATION.STAGGER_STEP / 1000),
                                            duration: 0.25,
                                        }}
                                    >
                                        {item.type === 'prompt' ? (
                                            <EditorialPromptCard
                                                prompt={item.data}
                                                handle={record.slug}
                                                variant="compact"
                                                showAuthor
                                            />
                                        ) : (
                                            <EpisodeRow item={item.data} />
                                        )}
                                    </motion.div>
                                ))}
                            </TabsContent>

                            <TabsContent value="listen" className="flex flex-col gap-6">
                                {episodes.map((ep, index) => (
                                    <motion.div
                                        key={`ep-${index}`}
                                        initial={{ opacity: 0, y: 6 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{
                                            delay: 0.3 + index * (TIMING.ANIMATION.STAGGER_STEP / 1000),
                                            duration: 0.25,
                                        }}
                                    >
                                        <EpisodeRow item={ep} />
                                    </motion.div>
                                ))}
                            </TabsContent>

                            <TabsContent value="respond" className="flex flex-col gap-6">
                                {prompts.map((prompt, index) => (
                                    <motion.div
                                        key={prompt.record.id}
                                        initial={{ opacity: 0, y: 6 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{
                                            delay: 0.3 + index * (TIMING.ANIMATION.STAGGER_STEP / 1000),
                                            duration: 0.25,
                                        }}
                                    >
                                        <EditorialPromptCard
                                            prompt={prompt}
                                            handle={record.slug}
                                            variant="compact"
                                            showAuthor
                                        />
                                    </motion.div>
                                ))}
                            </TabsContent>
                        </Tabs>
                    ) : hasEpisodes ? (
                        <div className="flex flex-col gap-6">
                            {episodes.map((ep, index) => (
                                <motion.div
                                    key={`ep-${index}`}
                                    initial={{ opacity: 0, y: 6 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{
                                        delay: 0.3 + index * (TIMING.ANIMATION.STAGGER_STEP / 1000),
                                        duration: 0.25,
                                    }}
                                >
                                    <EpisodeRow item={ep} />
                                </motion.div>
                            ))}
                        </div>
                    ) : hasPrompts ? (
                        <div className="flex flex-col gap-6">
                            {featuredPrompt && (
                                <motion.div
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ delay: 0.3, duration: 0.3 }}
                                >
                                    <EditorialPromptCard
                                        prompt={featuredPrompt}
                                        handle={record.slug}
                                        variant="featured"
                                        showAuthor
                                    />
                                </motion.div>
                            )}
                            {restPrompts.map((prompt, index) => (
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
                                        handle={record.slug}
                                        variant="compact"
                                        showAuthor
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
                            <EditorialTitle as="p">No content yet</EditorialTitle>
                            <EditorialLede className="text-ink-muted">
                                {record.name} hasn&apos;t published any content. Check
                                back soon.
                            </EditorialLede>
                        </div>
                    )}
                </motion.section>
            </div>
        </div>
    );
}
