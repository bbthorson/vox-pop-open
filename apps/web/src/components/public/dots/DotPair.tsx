'use client';

import React from 'react';
import { cn } from '@/lib/utils';

export type DotPairVariant = 'stacked' | 'orbit';

interface DotPairProps {
    /** Top / left / primary dot — the listen surface. */
    listen: React.ReactNode;
    /** Bottom / right / secondary dot — the reply surface. */
    reply: React.ReactNode;
    /**
     * Optional content rendered between the dots.
     * - `stacked`: sits on the vertical connector between listen and reply.
     * - `orbit`: renders below the dot cluster, inline with the arc.
     */
    between?: React.ReactNode;
    /**
     * Spatial arrangement:
     * - `stacked` (default): vertical column, listen on top, straight connector line.
     * - `orbit`: listen left-of-center, reply offset diagonally bottom-right,
     *   curved SVG arc connecting the two. Editorial default for prompt pages.
     */
    variant?: DotPairVariant;
    className?: string;
    /**
     * Bounding-box cap for `orbit` to prevent the arc from looking off-balance at
     * wide viewports. Defaults to 520px.
     */
    orbitMaxWidth?: number;
}

/**
 * DotPair — the spatial arrangement primitive for Vox Pop's listen/reply
 * metaphor. Replaces the core layout of `TwoDotsLayout` with explicit
 * variants so public pages can evolve their composition without touching
 * state logic (auth, merge, recording — those live in PublicPrompt).
 */
export function DotPair({
    listen,
    reply,
    between,
    variant = 'stacked',
    className,
    orbitMaxWidth = 520,
}: DotPairProps) {
    if (variant === 'stacked') {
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

    // orbit: listen sits upper-left of center, reply lower-right, curved arc between.
    return (
        <div
            className={cn('relative mx-auto w-full', className)}
            style={{ maxWidth: orbitMaxWidth }}
        >
            <div className="relative aspect-[5/4] w-full">
                {/* Curved arc connecting the two dots */}
                <svg
                    className="absolute inset-0 w-full h-full pointer-events-none"
                    viewBox="0 0 100 80"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                >
                    {/*
                      Arc from listen center (~28%, 32%) to reply center (~72%, 68%),
                      bowing outward to the right so the gesture reads
                      "creator speaks → listener answers."
                    */}
                    <path
                        d="M 28 32 C 62 28, 82 42, 72 68"
                        fill="none"
                        stroke="hsl(var(--rule))"
                        strokeWidth="0.4"
                        strokeLinecap="round"
                        strokeDasharray="0.6 1.2"
                        vectorEffect="non-scaling-stroke"
                    />
                </svg>

                {/* Listen dot — upper-left of center, primary */}
                <div
                    className="absolute"
                    style={{
                        left: '28%',
                        top: '32%',
                        transform: 'translate(-50%, -50%)',
                    }}
                >
                    {listen}
                </div>

                {/* Reply dot — lower-right, slightly smaller visual weight */}
                <div
                    className="absolute"
                    style={{
                        left: '72%',
                        top: '68%',
                        transform: 'translate(-50%, -50%)',
                    }}
                >
                    {reply}
                </div>
            </div>

            {between !== undefined && (
                <div className="mt-4 text-center max-w-prose mx-auto">{between}</div>
            )}
        </div>
    );
}
