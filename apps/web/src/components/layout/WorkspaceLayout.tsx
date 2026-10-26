'use client';

import * as React from 'react';
import { motion, AnimatePresence, useMotionValue, useReducedMotion } from 'framer-motion';
import { cn } from '@vox-pop/ui/lib/utils';
import { useMediaQuery } from '@vox-pop/ui/hooks/use-media-query';
import { TIMING } from '@/config/timing';

interface WorkspaceLayoutProps {
    listPane: React.ReactNode;
    detailPane: React.ReactNode;
    activeMobilePane?: 'list' | 'detail';
    /**
     * Optional callback fired when the user dismisses the detail pane — via
     * Escape, the detail's Back button, or (mobile) a swipe-back gesture. Tabs
     * pass their `handleClearSelection` so every dismissal path clears the
     * selection + URL param identically.
     */
    onEscape?: () => void;
    className?: string;
}

const PANE_EASE = [0.4, 0, 0.2, 1] as const;
const PANE_TRANSITION = {
    type: 'tween' as const,
    duration: TIMING.ANIMATION.PANE_SLIDE_MS / 1000,
    ease: PANE_EASE,
};

export function WorkspaceLayout({
    listPane,
    detailPane,
    activeMobilePane = 'list',
    onEscape,
    className,
}: WorkspaceLayoutProps) {
    const isMd = useMediaQuery('(min-width: 768px)');
    const reduceMotion = useReducedMotion();
    // The detail pane's horizontal offset, owned here rather than left for
    // framer to create. With drag enabled, swapping the pane's whole content
    // on a tap (the Relationships drill-in's levels) snapped `x` to the
    // `initial` value, `'100%'`: the pane went off-screen while still "open",
    // leaving the list showing. Framer's drag controls read `x` through
    // `getValue(axis, initial[axis])`, which falls back to `initial` when the
    // value is missing; an explicit motion value is never missing. Reduced
    // motion (no drag) never showed it. Guarded by
    // `e2e/relationships-drill-in.spec.ts` at phone width.
    const detailX = useMotionValue<number | string>(0);

    // Escape closes the detail pane (or clears selection on desktop where both
    // panes are visible). Guard against the user pressing Escape while focused
    // inside a text input or contentEditable — those handle Escape for their own
    // concerns (cancel inline edit, close native autocomplete).
    React.useEffect(() => {
        if (!onEscape) return;
        const handler = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            const target = e.target as HTMLElement | null;
            const tag = target?.tagName?.toLowerCase();
            if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;
            onEscape();
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, [onEscape]);

    // Desktop (md+): both panes side-by-side, no animation, no gesture. Early
    // return keeps framer-motion out of the desktop render path entirely.
    if (isMd) {
        return (
            <div className={cn('flex w-full h-full overflow-hidden relative', className)}>
                <div className="flex flex-col border-r border-border bg-surface-raised h-full w-[400px] lg:w-[460px] xl:w-[500px] flex-shrink-0">
                    {listPane}
                </div>
                <div className="flex flex-col bg-background h-full flex-1">
                    {detailPane}
                </div>
            </div>
        );
    }

    // Mobile (<md): the list stays mounted underneath so its scroll/state
    // persist and it's revealed during the swipe-back. The detail pane slides
    // over it via AnimatePresence (paired enter/exit) and can be dragged right
    // to dismiss. `initial={false}` suppresses the enter animation on first
    // paint (deep-linked `?replyId=` should appear instantly, not slide in).
    return (
        <div className={cn('relative w-full h-full overflow-hidden', className)}>
            {/* While the detail pane covers the list, mark the list `inert` so
                screen readers and Tab focus can't reach the hidden rows underneath. */}
            <div
                className="absolute inset-0 z-20 flex flex-col bg-surface-raised"
                inert={activeMobilePane === 'detail'}
            >
                {listPane}
            </div>

            <AnimatePresence initial={false}>
                {activeMobilePane === 'detail' && (
                    <motion.div
                        key="detail"
                        className="absolute inset-0 z-30 flex flex-col bg-background"
                        style={reduceMotion ? undefined : { x: detailX }}
                        // Drag-to-dismiss: rightward only, elastic rubber-band.
                        // Disabled under reduced motion.
                        drag={reduceMotion ? false : 'x'}
                        dragDirectionLock
                        dragConstraints={{ left: 0, right: 0 }}
                        dragElastic={{ left: 0, right: 0.9 }}
                        onDragEnd={(_, info) => {
                            const committed =
                                info.offset.x > TIMING.GESTURE.SWIPE_DISMISS_PX ||
                                info.velocity.x > TIMING.GESTURE.SWIPE_DISMISS_VELOCITY;
                            if (committed) onEscape?.();
                        }}
                        initial={reduceMotion ? { opacity: 0 } : { x: '100%' }}
                        animate={reduceMotion ? { opacity: 1 } : { x: 0 }}
                        exit={reduceMotion ? { opacity: 0 } : { x: '100%' }}
                        transition={PANE_TRANSITION}
                    >
                        {detailPane}
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}
