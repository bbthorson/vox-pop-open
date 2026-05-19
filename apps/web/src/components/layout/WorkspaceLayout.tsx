'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';
import { useMediaQuery } from '@/hooks/use-media-query';

interface WorkspaceLayoutProps {
    listPane: React.ReactNode;
    detailPane: React.ReactNode;
    activeMobilePane?: 'list' | 'detail';
    /**
     * Optional callback fired when the user presses Escape while a detail
     * pane is open (or on desktop, any time the layout is mounted with a
     * selection). Tabs typically pass their `handleClearSelection` to
     * symmetrize with the back-button click path.
     */
    onEscape?: () => void;
    className?: string;
}

const PANE_DEPTH = { list: 0, detail: 1 } as const;
const SLIDE_IN_RIGHT = 'animate-in slide-in-from-right duration-200 ease-[cubic-bezier(0.4,0,0.2,1)]';
const SLIDE_IN_LEFT = 'animate-in slide-in-from-left duration-200 ease-[cubic-bezier(0.4,0,0.2,1)]';

export function WorkspaceLayout({
    listPane,
    detailPane,
    activeMobilePane = 'list',
    onEscape,
    className,
}: WorkspaceLayoutProps) {
    const isMd = useMediaQuery('(min-width: 768px)');

    const prevActiveRef = React.useRef(activeMobilePane);
    const currentDepth = PANE_DEPTH[activeMobilePane];
    const prevDepth = PANE_DEPTH[prevActiveRef.current];
    const slideClass =
        currentDepth === prevDepth
            ? ''
            : currentDepth > prevDepth
                ? SLIDE_IN_RIGHT
                : SLIDE_IN_LEFT;

    React.useEffect(() => {
        prevActiveRef.current = activeMobilePane;
    }, [activeMobilePane]);

    // Escape closes the detail pane (or clears selection on desktop where
    // both panes are visible). Guard against the user pressing Escape while
    // focused inside a text input or contentEditable — those handle Escape
    // for their own concerns (cancel inline edit, close native autocomplete).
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

    return (
        <div className={cn('flex w-full h-full overflow-hidden relative', className)}>
            {/* List pane — 420–480px on md+; full width on mobile. */}
            {(isMd || activeMobilePane === 'list') && (
                <div
                    className={cn(
                        'flex-col border-r border-border bg-surface-raised h-full',
                        'w-full md:w-[400px] lg:w-[460px] xl:w-[500px] flex-shrink-0',
                        activeMobilePane === 'list'
                            ? `flex absolute inset-0 z-30 md:static md:flex ${slideClass} md:animate-none`
                            : 'hidden md:flex'
                    )}
                >
                    {listPane}
                </div>
            )}

            {/* Detail pane — flex-1 on md+; full width when active on mobile. */}
            {(isMd || activeMobilePane === 'detail') && (
                <div
                    className={cn(
                        'flex-col bg-background h-full',
                        'w-full md:flex-1',
                        activeMobilePane === 'detail'
                            ? `flex absolute inset-0 z-30 md:static md:flex ${slideClass} md:animate-none`
                            : 'hidden md:flex'
                    )}
                >
                    {detailPane}
                </div>
            )}
        </div>
    );
}
