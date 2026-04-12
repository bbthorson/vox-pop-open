'use client';

import React from 'react';
import { motion } from 'framer-motion';

/** Labels hidden below this dot size (too cramped) */
const DOT_LABEL_MIN = 140;

interface DotProps {
    children: React.ReactNode;
    /** Visual variant — filled (has content) or empty (awaiting content) */
    variant: 'filled' | 'empty';
    /** Tailwind size classes (fallback when style is not set) */
    className?: string;
    /** Inline style for dynamic pixel sizing */
    style?: React.CSSProperties;
    /** Action label shown inside the dot (e.g., "LISTEN", "REPLY") */
    label?: string;
    /** Where the label sits inside the circle */
    labelPosition?: 'top' | 'bottom';
    /** Current dot size in px — label hides when too small */
    dotSize?: number | null;
    /** Framer Motion layoutId for smooth transitions between instances */
    layoutId?: string;
}

/**
 * Dot — The shared circular container used across the Vox Pop UI.
 *
 * Two variants communicate content state:
 * - `filled`: Has content (listen dot, record dot) — background fill, heavier border
 * - `empty`: Awaiting content (reply dot) — minimal, lighter appearance
 *
 * Accepts `className` as a Tailwind fallback and `style` for dynamic pixel sizing.
 * Uses Framer Motion `layout` for smooth size transitions (e.g. normal ↔ auth mode).
 *
 * Labels ("LISTEN", "REPLY") render inside the dot when large enough (≥ 140px).
 */
export function Dot({
    children,
    variant,
    className = '',
    style,
    label,
    labelPosition = 'bottom',
    dotSize,
    layoutId,
}: DotProps) {
    const isFilled = variant === 'filled';
    const showLabel = label && (!dotSize || dotSize >= DOT_LABEL_MIN);
    const labelClasses = labelPosition === 'top' ? 'top-[18%]' : 'bottom-[18%]';

    return (
        <motion.div
            layout
            layoutId={layoutId}
            className={`rounded-full flex items-center justify-center transition-colors relative overflow-hidden ${className} ${
                isFilled
                    ? 'border-2 border-border bg-card shadow-lg'
                    : 'border-2 border-border/40 bg-card/20 shadow-md'
            }`}
            style={style}
            transition={{ type: 'spring', stiffness: 300, damping: 30 }}
        >
            <div className="w-full h-full flex items-center justify-center">
                {children}
            </div>
            {showLabel && (
                <span className={`absolute ${labelClasses} left-0 right-0 text-center text-xs font-semibold tracking-widest text-muted-foreground/50 pointer-events-none select-none uppercase`}>
                    {label}
                </span>
            )}
        </motion.div>
    );
}
