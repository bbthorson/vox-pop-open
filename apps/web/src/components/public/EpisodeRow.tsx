'use client';

import React from 'react';
import { Headphones, ExternalLink } from 'lucide-react';
import type { RssItem } from '@vox-pop/core/services/rss';

interface EpisodeRowProps {
    item: RssItem;
}

/**
 * EpisodeRow — A podcast episode from the org's RSS feed.
 *
 * Visual structure mirrors PromptRow but links to the original episode
 * on the podcast platform (external link, opens in new tab).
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
            <div className="flex items-center gap-3 py-3 px-3 rounded-xl border border-border/40 bg-card/30 transition-all duration-200 group-hover:bg-card group-hover:border-border group-hover:shadow-md">
                {/* Headphones icon */}
                <div className="flex-shrink-0 w-8 h-8 rounded-full bg-muted/50 flex items-center justify-center">
                    <Headphones className="w-4 h-4 text-muted-foreground" />
                </div>

                {/* Episode info */}
                <div className="flex-1 min-w-0">
                    <h3 className="font-medium text-sm leading-snug group-hover:text-primary transition-colors truncate">
                        {item.title || 'Untitled Episode'}
                    </h3>
                    {item.content && (
                        <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">
                            {item.content}
                        </p>
                    )}
                </div>

                {/* Date + external link indicator */}
                <div className="flex-shrink-0 flex items-center gap-2 text-xs text-muted-foreground">
                    {formattedDate && <span>{formattedDate}</span>}
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>
            </div>
        </a>
    );
}
