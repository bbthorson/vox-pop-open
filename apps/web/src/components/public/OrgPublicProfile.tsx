'use client';

import React, { useMemo } from 'react';
import { motion } from 'framer-motion';
import { type OrganizationView, type PromptView } from 'shared/types';
import type { RssSummary } from '@/services/rss';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState } from '@/components/ui/EmptyState';
import { PromptRow } from '@/components/public/PromptRow';
import { EpisodeRow } from '@/components/public/EpisodeRow';
import { MessageSquare, Globe, Headphones, Mic } from 'lucide-react';
import { getInitials } from '@/lib/utils/get-initials';
import { APP_CONFIG } from '@/config/app';
import { TIMING } from '@/config/timing';

interface OrgPublicProfileProps {
    org: OrganizationView;
    prompts: PromptView[];
    rssSummary: RssSummary | null;
}

/**
 * OrgPublicProfile — Public page for an organization.
 *
 * Shows the org's identity (logo, name, description) followed by
 * a tabbed view of podcast episodes (from RSS) and active prompts.
 * When both content types exist, an "All" tab interleaves them chronologically.
 */
export function OrgPublicProfile({ org, prompts, rssSummary }: OrgPublicProfileProps) {
    const { record } = org;
    const episodes = useMemo(() => rssSummary?.items || [], [rssSummary]);
    const hasEpisodes = episodes.length > 0;
    const hasPrompts = prompts.length > 0;
    const showTabs = hasEpisodes && hasPrompts;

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
        <div className="flex flex-col items-center w-full max-w-md mx-auto px-4 pt-4 pb-6">
            {/* Structured data */}
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{
                    __html: JSON.stringify({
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

            {/* Org Header */}
            <motion.div
                className="flex flex-col items-center pt-6 pb-4"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3 }}
            >
                <div className="w-28 h-28 rounded-full border-2 border-border bg-card shadow-lg flex items-center justify-center overflow-hidden">
                    <Avatar className="h-full w-full">
                        <AvatarImage
                            src={record.avatarUrl || undefined}
                            alt={record.name}
                        />
                        <AvatarFallback className="text-2xl font-bold">
                            {getInitials(record.name)}
                        </AvatarFallback>
                    </Avatar>
                </div>

                <h1 className="text-xl font-bold font-heading mt-3 text-center">
                    {record.name}
                </h1>
                {record.description && (
                    <p className="text-sm text-muted-foreground text-center mt-1 max-w-[320px] leading-relaxed">
                        {record.description}
                    </p>
                )}
                {record.websiteUrl && (
                    <a
                        href={record.websiteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-primary mt-2 hover:underline"
                    >
                        <Globe className="w-3 h-3" />
                        {new URL(record.websiteUrl).hostname}
                    </a>
                )}
            </motion.div>

            {/* Connection line */}
            <motion.div
                className="w-px h-6 bg-border"
                initial={{ scaleY: 0 }}
                animate={{ scaleY: 1 }}
                transition={{ delay: 0.2, duration: 0.3 }}
            />

            {/* Content */}
            <motion.div
                className="w-full"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 0.3, duration: 0.3 }}
            >
                {showTabs ? (
                    <Tabs defaultValue="all" className="w-full">
                        <TabsList className="w-full grid grid-cols-3 mb-3">
                            <TabsTrigger value="all" className="text-xs">
                                All
                            </TabsTrigger>
                            <TabsTrigger value="listen" className="text-xs">
                                <Headphones className="w-3 h-3 mr-1" />
                                Listen
                            </TabsTrigger>
                            <TabsTrigger value="respond" className="text-xs">
                                <Mic className="w-3 h-3 mr-1" />
                                Respond
                            </TabsTrigger>
                        </TabsList>

                        <TabsContent value="all" className="space-y-2">
                            {interleavedItems.map((item, index) => (
                                <motion.div
                                    key={item.type === 'prompt' ? item.data.record.id : `ep-${index}`}
                                    initial={{ opacity: 0, x: -10 }}
                                    animate={{ opacity: 1, x: 0 }}
                                    transition={{
                                        delay: 0.4 + index * (TIMING.ANIMATION.STAGGER_STEP / 1000),
                                        duration: 0.25,
                                    }}
                                >
                                    {item.type === 'prompt' ? (
                                        <PromptRow prompt={item.data} handle={record.slug} showAuthor />
                                    ) : (
                                        <EpisodeRow item={item.data} />
                                    )}
                                </motion.div>
                            ))}
                        </TabsContent>

                        <TabsContent value="listen" className="space-y-2">
                            {episodes.map((ep, index) => (
                                <motion.div
                                    key={`ep-${index}`}
                                    initial={{ opacity: 0, x: -10 }}
                                    animate={{ opacity: 1, x: 0 }}
                                    transition={{
                                        delay: 0.4 + index * (TIMING.ANIMATION.STAGGER_STEP / 1000),
                                        duration: 0.25,
                                    }}
                                >
                                    <EpisodeRow item={ep} />
                                </motion.div>
                            ))}
                        </TabsContent>

                        <TabsContent value="respond" className="space-y-2">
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
                                    <PromptRow prompt={prompt} handle={record.slug} showAuthor />
                                </motion.div>
                            ))}
                        </TabsContent>
                    </Tabs>
                ) : hasEpisodes ? (
                    <div className="space-y-2">
                        {episodes.map((ep, index) => (
                            <motion.div
                                key={`ep-${index}`}
                                initial={{ opacity: 0, x: -10 }}
                                animate={{ opacity: 1, x: 0 }}
                                transition={{
                                    delay: 0.4 + index * (TIMING.ANIMATION.STAGGER_STEP / 1000),
                                    duration: 0.25,
                                }}
                            >
                                <EpisodeRow item={ep} />
                            </motion.div>
                        ))}
                    </div>
                ) : hasPrompts ? (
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
                                <PromptRow prompt={prompt} handle={record.slug} showAuthor />
                            </motion.div>
                        ))}
                    </div>
                ) : (
                    <div className="py-12">
                        <EmptyState
                            icon={MessageSquare}
                            title="No Content Yet"
                            description={`${record.name} hasn't published any content yet. Check back later!`}
                        />
                    </div>
                )}
            </motion.div>
        </div>
    );
}
