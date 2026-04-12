'use client';

import React from 'react';
import Link from 'next/link';
import { type PromptView } from 'shared/types';

interface PromptRowProps {
    prompt: PromptView;
    /** Handle used in the URL — org slug or user handle */
    handle: string;
    /** Show "by @authorHandle" attribution (for org pages with multiple authors) */
    showAuthor?: boolean;
}

/**
 * PromptRow — A single "line" to connect on.
 *
 * Shows the prompt title + description, with a small empty dot
 * on the right edge — the reply dot waiting for the visitor to tap in.
 * The entire row is a link to the full two-dots conversation view.
 */
export function PromptRow({ prompt, handle, showAuthor = false }: PromptRowProps) {
    return (
        <Link
            href={`/${handle}/${prompt.record.id}`}
            prefetch={false}
            className="group block"
        >
            <div className="flex items-center gap-3 py-3 px-3 rounded-xl border border-border/40 bg-card/30 transition-all duration-200 group-hover:bg-card group-hover:border-border group-hover:shadow-md">
                {/* Prompt info */}
                <div className="flex-1 min-w-0">
                    <h3 className="font-medium text-sm leading-snug group-hover:text-primary transition-colors truncate">
                        {prompt.record.title}
                    </h3>
                    {prompt.record.description && (
                        <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">
                            {prompt.record.description}
                        </p>
                    )}
                    {showAuthor && prompt.author?.handle && (
                        <p className="text-xs text-muted-foreground/70 mt-0.5">
                            by @{prompt.author.handle}
                        </p>
                    )}
                </div>

                {/* Empty dot — the reply waiting to happen */}
                <div className="flex-shrink-0 w-8 h-8 rounded-full border-2 border-border/40 bg-card/20 flex items-center justify-center transition-colors group-hover:border-primary/40">
                    <div className="w-2 h-2 rounded-full bg-primary/30 group-hover:bg-primary/60 transition-colors" />
                </div>
            </div>
        </Link>
    );
}
