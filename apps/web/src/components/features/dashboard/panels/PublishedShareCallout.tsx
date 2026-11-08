'use client';

import Link from 'next/link';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { PromptView } from 'shared/types/views';
import { Check, Share2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Notice } from '@vox-pop/ui/components/ui/notice';
import { EditorialMeta } from '@vox-pop/brand-ui';
import { TIMING } from '@/config/timing';
import { canSharePrompt, promptPublicUrl, sharePromptLink, type ShareOutcome } from '@/lib/prompt-share';
import { canMakeShareVideo } from '../ShareVideoSection';

interface PublishedShareCalloutProps {
    prompt: PromptView;
    onDismiss?: () => void;
    /** Open the full `SharePromptDialog` (embed code, share video). */
    onOpenShareDialog: () => void;
}

/**
 * The moment straight after Publish: the prompt's link, ready to send.
 *
 * A creator coming out of `/prompts/new` has one job left, and it is getting
 * the link to their audience: nobody can reply until they have it. This used
 * to be a notice with a "Get the link" button that opened `SharePromptDialog`,
 * so the link itself was two steps away at the one moment it matters most.
 * Now the link is on the pane, with a single Share (or Copy, where the browser
 * has no share sheet) beside it; the dialog stays one tap away for the embed
 * code and the share video, which are second steps.
 *
 * Still inline rather than an auto-opened modal: on mobile the detail pane is
 * itself sliding in over the list, and a dialog landing on that transition
 * reads as an interruption.
 *
 * apps/mobile does the same hand-off in its own idiom: the Prompts tab opens
 * the system share sheet on arrival (`app/prompts/new.tsx`).
 */
/**
 * Whether the browser has a share sheet. Never changes for a page's lifetime,
 * so the store has nothing to subscribe to; the server snapshot is `false`
 * (no `navigator` there), and React re-reads it on hydration.
 */
const noSubscription = () => () => {};
const hasNativeShare = () => typeof navigator !== 'undefined' && typeof navigator.share === 'function';

export function PublishedShareCallout({ prompt, onDismiss, onOpenShareDialog }: PublishedShareCalloutProps) {
    const shareable = canSharePrompt(prompt);
    const url = shareable ? promptPublicUrl(prompt) : '';
    const [linkState, setLinkState] = useState<'idle' | ShareOutcome>('idle');
    const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    // `sharePromptLink` opens the OS share sheet where there is one and copies
    // otherwise; the label says which the creator is about to get.
    const hasShareSheet = useSyncExternalStore(noSubscription, hasNativeShare, () => false);
    useEffect(
        () => () => {
            if (resetTimer.current) clearTimeout(resetTimer.current);
        },
        [],
    );

    const handleShare = async () => {
        const outcome = await sharePromptLink(prompt);
        // The share sheet is its own confirmation; only a copy needs one here.
        if (outcome === 'shared') return;
        if (outcome === 'error') toast.error('Copy failed. Select the link and copy it.');
        setLinkState(outcome);
        if (resetTimer.current) clearTimeout(resetTimer.current);
        resetTimer.current = setTimeout(() => setLinkState('idle'), TIMING.TOAST_RESET);
    };

    const moreLabel = canMakeShareVideo(prompt) ? 'Embed code & share video' : 'Embed code';

    return (
        <Notice
            tone="primary"
            data-testid="prompt-published-share-callout"
            title={
                <>
                    <EditorialMeta as="span" className="block text-primary">
                        Your prompt is live
                    </EditorialMeta>
                    <span className="mt-1 block text-base font-semibold text-foreground">
                        Send it to your audience
                    </span>
                </>
            }
            titleAs="h3"
            onDismiss={onDismiss}
            dismissLabel="Dismiss share suggestion"
        >
            {shareable ? (
                <div className="space-y-3">
                    <span className="block text-muted-foreground">
                        Nobody can reply until they have the link. Their answers land right here.
                    </span>
                    {/* The URL gets a row of its own: it is the one string the
                        creator wants to eyeball before sending (is that my
                        handle?), and beside a button the pane's width clipped it
                        to "http://localhos" on a phone. A readonly input, not
                        plain text, so it stays selectable where the clipboard
                        API is unavailable, as in SharePromptDialog. */}
                    <Input
                        readOnly
                        value={url}
                        aria-label="Public link"
                        onFocus={(e) => e.currentTarget.select()}
                        className="font-mono text-xs bg-background"
                        data-testid="prompt-published-share-url"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                        <Button
                            type="button"
                            onClick={handleShare}
                            data-testid="prompt-published-share-link"
                        >
                            {linkState === 'copied' ? (
                                <>
                                    <Check className="h-4 w-4 mr-2" />
                                    Copied
                                </>
                            ) : (
                                <>
                                    <Share2 className="h-4 w-4 mr-2" />
                                    {hasShareSheet ? 'Share' : 'Copy link'}
                                </>
                            )}
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            onClick={onOpenShareDialog}
                            data-testid="prompt-published-share-button"
                        >
                            {moreLabel}
                        </Button>
                    </div>
                    <p className="sr-only" role="status" aria-live="polite">
                        {linkState === 'copied'
                            ? 'Link copied to clipboard.'
                            : linkState === 'error'
                              ? 'Could not copy. Select the link and copy it manually.'
                              : ''}
                    </p>
                </div>
            ) : (
                // Same blocker SharePromptDialog explains: a public link is
                // built from the creator's handle, so without one there is no
                // URL to hand out. Said here, where they would otherwise find
                // an empty box.
                <span className="text-muted-foreground" data-testid="prompt-published-share-blocked">
                    It needs a handle before anyone can reach it: the public link is built from
                    yours. Set one in your{' '}
                    <Link href="/settings/profile" className="underline underline-offset-4">
                        profile settings
                    </Link>{' '}
                    and the link will appear here.
                </span>
            )}
        </Notice>
    );
}
