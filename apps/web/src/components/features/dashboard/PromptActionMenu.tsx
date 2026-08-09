'use client';

import React, { useState } from 'react';
import type { PromptView } from 'shared/types/views';
import { Share2 } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';
import { SharePromptDialog } from './SharePromptDialog';

interface PromptActionMenuProps {
    prompt: PromptView;
    /** Button size variant — matches the host bar's sizing. */
    size?: 'compact' | 'default';
}

/**
 * Share affordance for a prompt — opens the shared `SharePromptDialog`.
 *
 * Was a dropdown of three disconnected actions (Copy Link / Embed Code /
 * Share Video) until the distribute step landed. Everything it used to render
 * now lives in one modal, so this component is just the trigger and the
 * post-publish callout in `PerformanceDetailPanel` opens the exact same
 * surface (tech-debt #4b, archived to
 * `docs/archive/tech-debt-resolved-2026H1.md`).
 *
 * Rendered by the Performance tab's per-row actions (`PerformanceListPanel`).
 * The detail pane deliberately mounts its own `SharePromptDialog` instead of
 * this trigger, so its header action and post-publish callout open a single
 * shared dialog instance.
 */
export function PromptActionMenu({ prompt, size = 'compact' }: PromptActionMenuProps) {
    const [shareOpen, setShareOpen] = useState(false);

    return (
        <>
            <Button
                variant="ghost"
                size="icon"
                className={size === 'compact' ? 'h-8 w-8' : ''}
                title="Share"
                aria-label="Share prompt"
                onClick={() => setShareOpen(true)}
            >
                <Share2 className="h-4 w-4" />
            </Button>

            <SharePromptDialog prompt={prompt} open={shareOpen} onOpenChange={setShareOpen} />
        </>
    );
}
