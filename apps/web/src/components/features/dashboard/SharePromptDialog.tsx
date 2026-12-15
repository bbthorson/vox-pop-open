'use client';

import Link from 'next/link';
import React, { useEffect, useRef, useState } from 'react';
import type { PromptView } from 'shared/types/views';
import { Check, Copy, Share2 } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@vox-pop/ui/components/ui/dialog';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Label } from '@vox-pop/ui/components/ui/label';
import { toast } from 'sonner';
import { TIMING } from '@/config/timing';
import {
    copyText,
    promptEmbedCode,
    canSharePrompt,
    promptPublicUrl,
    sharePromptLink,
    type ShareOutcome,
} from '@/lib/prompt-share';
import { ShareVideoSection, canMakeShareVideo } from './ShareVideoSection';

interface SharePromptDialogProps {
    prompt: PromptView;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

/** Per-control confirmation state: quiet, or the outcome of the last attempt. */
type FlashState = 'idle' | ShareOutcome;

/**
 * SharePromptDialog — the single "distribute this prompt" surface.
 *
 * Every share entry point in the dashboard opens this one modal: the action
 * button on a prompt row, the prompt detail panel's header, and the
 * post-publish callout a creator lands on straight out of `/prompts/new`.
 * Building it once was the explicit ask in tech-debt #4b, archived to
 * `docs/archive/tech-debt-resolved-2026H1.md` ("that distribute view is wanted
 * in **two** places … so build it **once** as a shared
 * component") — before this, the only share UI was a dropdown of three
 * disconnected actions, so the post-publish moment had nothing to reuse.
 *
 */
export function SharePromptDialog({ prompt, open, onOpenChange }: SharePromptDialogProps) {
    const [linkState, setLinkState] = useState<FlashState>('idle');
    const [embedState, setEmbedState] = useState<FlashState>('idle');
    // One pending reset per control, keyed by the setter. A plain array would
    // grow for the whole life of the dialog (every tap appends, nothing prunes)
    // and re-tapping one control would leave its earlier timer to fire late.
    const resetTimers = useRef(new Map<unknown, ReturnType<typeof setTimeout>>());

    // No handle, no working link. This is the one case where every share
    // affordance below would hand the creator a URL that resolves to nothing,
    // so the dialog says what is missing instead of rendering one.
    const shareable = canSharePrompt(prompt);
    const url = shareable ? promptPublicUrl(prompt) : '';
    const embedCode = shareable ? promptEmbedCode(prompt) : '';

    useEffect(() => {
        const timers = resetTimers.current;
        return () => timers.forEach(clearTimeout);
    }, []);

    // Flash a confirmation on the control that was tapped, then settle back.
    // Kept on the button rather than only in a toast — the confirmation belongs
    // where the tap landed (same reasoning as the public page's share button).
    const flash = (
        setter: React.Dispatch<React.SetStateAction<FlashState>>,
        outcome: ShareOutcome,
    ) => {
        setter(outcome);
        if (outcome === 'error') toast.error('Copy failed');
        const pending = resetTimers.current.get(setter);
        if (pending) clearTimeout(pending);
        resetTimers.current.set(
            setter,
            setTimeout(() => setter('idle'), TIMING.TOAST_RESET),
        );
    };

    const handleShareLink = async () => {
        const outcome = await sharePromptLink(prompt);
        // The OS share sheet is self-evidently "something happened" — only the
        // clipboard fallback needs an inline confirmation.
        if (outcome !== 'shared') flash(setLinkState, outcome);
    };

    const handleCopyEmbed = async () => {
        flash(setEmbedState, await copyText(embedCode));
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            {/* `lg`, not `md`: the public link sits on one row with the Share
                button, and at `md` the readonly input clipped the URL around
                the handle — the one string the creator most wants to eyeball
                before sending it. */}
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>Share this prompt</DialogTitle>
                    <DialogDescription>
                        Anyone with the link can listen and record a reply — no account needed
                        until they send it.
                        {prompt.visibility === 'unlisted' &&
                            ' This prompt is unlisted: it stays off your profile, but the link is not private.'}
                    </DialogDescription>
                </DialogHeader>

                {!shareable ? (
                    <p className="text-sm text-muted-foreground" data-testid="share-prompt-blocked">
                        This prompt needs a handle before it can be shared — a public link is
                        built from yours. Set one in your{' '}
                        <Link href="/settings/profile" className="underline underline-offset-4">
                            profile settings
                        </Link>{' '}
                        and the link and embed code will appear here.
                    </p>
                ) : (
                <div className="space-y-5">
                    {/* Link — the primary action. A readonly input rather than
                        plain text so the URL stays selectable on platforms
                        where the clipboard API is unavailable. */}
                    <div className="space-y-2">
                        <Label htmlFor="share-prompt-url">
                            {prompt.visibility === 'unlisted' ? 'Unlisted link' : 'Public link'}
                        </Label>
                        <div className="flex gap-2">
                            <Input
                                id="share-prompt-url"
                                readOnly
                                value={url}
                                onFocus={(e) => e.currentTarget.select()}
                                className="font-mono text-xs"
                                data-testid="share-prompt-url"
                            />
                            <Button
                                type="button"
                                onClick={handleShareLink}
                                className="shrink-0"
                                data-testid="share-prompt-link-button"
                            >
                                {linkState === 'copied' ? (
                                    <>
                                        <Check className="h-4 w-4 mr-2" />
                                        Copied
                                    </>
                                ) : (
                                    <>
                                        <Share2 className="h-4 w-4 mr-2" />
                                        Share
                                    </>
                                )}
                            </Button>
                        </div>
                    </div>

                    {/* Embed */}
                    <div className="space-y-2">
                        <p className="text-sm font-medium leading-none">Embed on a website</p>
                        <div className="relative">
                            <pre className="p-4 pr-12 rounded-lg bg-secondary text-xs overflow-x-auto whitespace-pre-wrap break-all max-h-40 overflow-y-auto">
                                {embedCode}
                            </pre>
                            <Button
                                size="sm"
                                variant="secondary"
                                className="absolute top-2 right-2 h-9 w-9 p-0"
                                onClick={handleCopyEmbed}
                                aria-label="Copy embed code"
                            >
                                {embedState === 'copied' ? (
                                    <Check className="h-4 w-4" aria-hidden="true" />
                                ) : (
                                    <Copy className="h-4 w-4" aria-hidden="true" />
                                )}
                            </Button>
                        </div>
                    </div>

                    {/* Share video — the prompt as an audiogram mp4, rendered
                        in this tab. Author-only: a prompt is the creator's own
                        voice to publish (specs/future/social-video-revival.md
                        § 1). */}
                    {canMakeShareVideo(prompt) && <ShareVideoSection prompt={prompt} />}
                </div>
                )}

                {/* Copy outcomes, announced. The inline check marks are visual
                    only; screen-reader users get the same confirmation here. */}
                <p className="sr-only" role="status" aria-live="polite">
                    {linkState === 'copied' || embedState === 'copied'
                        ? 'Copied to clipboard.'
                        : linkState === 'error' || embedState === 'error'
                          ? 'Could not copy. Select the text and copy it manually.'
                          : ''}
                </p>
            </DialogContent>
        </Dialog>
    );
}
