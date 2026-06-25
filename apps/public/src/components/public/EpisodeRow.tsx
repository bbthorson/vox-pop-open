'use client';

import React from 'react';
import { Headphones, ExternalLink } from 'lucide-react';
import type { RssItem } from '@antiphony/core/services/rss';

interface EpisodeRowProps {
    item: RssItem;
}

/**
 * EpisodeRow — A podcast episode from the org's RSS feed.
 *
 * Keeps a distinct compact, horizontal shape from the prompt cards (it's
 * external podcast content, not VoxPop-native), but renders in the
 * editorial register — warm paper surface, hairline rule, ink ramp — so it
 * sits cohesively beside `EditorialPromptCard` in the interleaved "All"
 * feed rather than reading as a stray workspace component. Links to the
 * original episode on the podcast platform (external, new tab).
 */
export function EpisodeRow({ item }: EpisodeRowProps) {
    const formattedDate = item.pubDate
        ? new Date(item.pubDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
        : null;

    return (
        <a
            href={item.link || '#'}
            target="_blank"
            rel="noopener noreferrer"
            className="group block"
        >
            <div className="flex items-center gap-3 py-3 px-4 rounded-2xl border border-rule/60 bg-surface-raised transition-all duration-200 group-hover:border-primary/40 group-hover:shadow-editorial">
                {/* Headphones marker — signals this is listen-side podcast content */}
                <div className="flex-shrink-0 w-8 h-8 rounded-full bg-surface-sunken flex items-center justify-center">
                    <Headphones className="w-4 h-4 text-ink-muted" />
                </div>

                {/* Episode info */}
                <div className="flex-1 min-w-0">
                    <h3 className="font-heading font-bold text-sm leading-snug text-ink-strong group-hover:text-primary transition-colors truncate">
                        {item.title || 'Untitled Episode'}
                    </h3>
                    {item.content && (
                        <p className="text-xs text-ink-muted mt-0.5 line-clamp-1">
                            {item.content}
                        </p>
                    )}
                </div>

                {/* Date + persistent external-link indicator. Kept always
                    visible (not hover-only) so the "opens off-site" signal
                    reaches touch users, who have no hover state. */}
                <div className="flex-shrink-0 flex items-center gap-2 text-xs text-ink-subtle">
                    {formattedDate && <span>{formattedDate}</span>}
                    <ExternalLink
                        className="w-3 h-3 opacity-60 group-hover:opacity-100 transition-opacity"
                        aria-label="Opens on the podcast platform"
                    />
                </div>
            </div>
        </a>
    );
}
