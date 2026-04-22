'use client';

import React from 'react';
import { cn } from '@/lib/utils';

interface DotPairProps {
    /** Top dot — the listen surface. */
    listen: React.ReactNode;
    /** Bottom dot — the reply surface. */
    reply: React.ReactNode;
    /**
     * Optional content rendered between the dots. Sits on the vertical
     * connector with a small hairline above and below.
     */
    between?: React.ReactNode;
    className?: string;
}

/**
 * DotPair — the spatial arrangement primitive for Vox Pop's listen/reply
 * metaphor. Vertical column: listen on top, optional connector content in
 * the middle, reply on the bottom.
 *
 * Used by `PublicPrompt` to compose `DotMark` + prompt copy into the
 * signature two-dots hero. State logic (auth, merge, recording) lives in
 * the consumer, not here — this component is pure layout.
 *
 * (Historical note: an `orbit` variant — diagonal arrangement with a curved
 * arc — was built alongside `stacked` in PR #301 and removed in the
 * orbit-cleanup PR. If a future marketing surface wants an asymmetric
 * composition, bring it back at that point with the context to tune it.)
 */
export function DotPair({ listen, reply, between, className }: DotPairProps) {
    return (
        <div className={cn('flex flex-col items-center w-full', className)}>
            <div className="shrink-0">{listen}</div>
            {between !== undefined && (
                <div className="flex flex-col items-center py-3 w-full">
                    <div className="w-px h-4 bg-rule/60 shrink-0" />
                    <div className="text-center py-2 px-2 max-w-prose">{between}</div>
                    <div className="w-px h-4 bg-rule/60 shrink-0" />
                </div>
            )}
            <div className="shrink-0">{reply}</div>
        </div>
    );
}
