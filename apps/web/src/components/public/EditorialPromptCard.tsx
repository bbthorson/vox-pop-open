'use client';

import React from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { Play } from 'lucide-react';
import { cn } from '@/lib/utils';
import { type PromptView } from 'shared/types';
import { DotMark } from '@/components/public/dots/DotMark';
import { EditorialMeta } from '@/components/public/typography';

interface EditorialPromptCardProps {
    prompt: PromptView;
    /** Handle used in the URL — org slug or user handle. */
    handle: string;
    /**
     * Featured cards use a larger display scale (for the first prompt on
     * a profile page). Compact cards read as a list.
     */
    variant?: 'featured' | 'compact';
    /** Show "by @author" — useful for org pages that aggregate authors. */
    showAuthor?: boolean;
    className?: string;
}

function formatCount(n: number): string {
    if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
    return `${n}`;
}

/**
 * EditorialPromptCard — the profile-list card for a creator's prompts.
 *
 * Replaces the tiny `PromptRow` treatment with a proper editorial card:
 * serif title, readable description, a `DotMark` reply-count indicator
 * instead of the 8px right-edge dot. Two variants — `featured` gets
 * display-scale typography, `compact` is the list tier.
 */
export function EditorialPromptCard({
    prompt,
    handle,
    variant = 'compact',
    showAuthor = false,
    className,
}: EditorialPromptCardProps) {
    const { record } = prompt;
    const replyCount = prompt.replyCount ?? 0;
    const isFeatured = variant === 'featured';

    return (
        <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25 }}
        >
            <Link
                href={`/${handle}/${record.id}`}
                prefetch={false}
                className={cn(
                    'group block rounded-2xl border border-rule/60 bg-surface-raised transition-all duration-200 hover:border-primary/40 hover:shadow-editorial',
                    isFeatured ? 'p-6 md:p-8' : 'p-5',
                    className
                )}
            >
                <div className="flex items-start gap-4">
                    <div className="flex-1 min-w-0">
                        {/* Top-meta row: featured badge or author */}
                        {(isFeatured || showAuthor) && (
                            <div className="mb-2 flex items-center gap-3">
                                {isFeatured && (
                                    <EditorialMeta className="text-accent-warm">
                                        Featured
                                    </EditorialMeta>
                                )}
                                {showAuthor && prompt.author?.handle && (
                                    <span className="text-xs text-ink-muted">
                                        by @{prompt.author.handle}
                                    </span>
                                )}
                            </div>
                        )}

                        <h3
                            className={cn(
                                'font-heading font-bold text-ink-strong leading-editorial group-hover:text-primary transition-colors',
                                isFeatured
                                    ? 'text-2xl md:text-3xl'
                                    : 'text-lg md:text-xl'
                            )}
                        >
                            {record.title}
                        </h3>

                        {record.description && (
                            <p
                                className={cn(
                                    'mt-2 text-ink-muted leading-relaxed',
                                    isFeatured ? 'text-base line-clamp-3' : 'text-sm line-clamp-2'
                                )}
                            >
                                {record.description}
                            </p>
                        )}

                        {/* Bottom-meta row: audio indicator + reply count */}
                        <div className="mt-4 flex items-center gap-4 text-xs text-ink-subtle">
                            {record.audioUrl && (
                                <span className="inline-flex items-center gap-1.5">
                                    <Play className="h-3 w-3" />
                                    Audio prompt
                                </span>
                            )}
                            <span className="inline-flex items-center gap-2">
                                <DotMark
                                    variant={replyCount > 0 ? 'filled' : 'ghost'}
                                    tone="accent-warm"
                                    size={isFeatured ? 20 : 16}
                                    className="shadow-none"
                                />
                                <EditorialMeta className="text-ink-muted">
                                    {formatCount(replyCount)} {replyCount === 1 ? 'reply' : 'replies'}
                                </EditorialMeta>
                            </span>
                        </div>
                    </div>
                </div>
            </Link>
        </motion.div>
    );
}
