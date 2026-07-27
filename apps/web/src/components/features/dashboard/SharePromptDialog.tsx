'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { PromptView } from 'shared/types/views';
import { Check, Copy, Share2, Video } from 'lucide-react';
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
import { ShareVideoDialog } from './ShareVideoDialog';
import { TIMING } from '@/config/timing';
import {
    copyText,
    promptEmbedCode,
    promptPublicUrl,
    sharePromptLink,
    type ShareOutcome,
} from '@/lib/prompt-share';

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
 * Building it once was the explicit ask in tech-debt #4b ("that distribute
 * view is wanted in **two** places … so build it **once** as a shared
 * component") — before this, the only share UI was a dropdown of three
 * disconnected actions, so the post-publish moment had nothing to reuse.
 *
 * Video generation keeps its own dialog (`ShareVideoDialog`): it's a
 * long-running async job with its own status machine, not a copyable string.
 */
export function SharePromptDialog({ prompt, open, onOpenChange }: SharePromptDialogProps) {
    const [linkState, setLinkState] = useState<FlashState>('idle');
    const [embedState, setEmbedState] = useState<FlashState>('idle');
    const [videoDialogOpen, setVideoDialogOpen] = useState(false);
    // One pending reset per control, keyed by the setter. A plain array would
    // grow for the whole life of the dialog (every tap appends, nothing prunes)
    // and re-tapping one control would leave its earlier timer to fire late.
    const resetTimers = useRef(new Map<unknown, ReturnType<typeof setTimeout>>());

    const url = promptPublicUrl(prompt);
    const embedCode = promptEmbedCode(prompt);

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

    // Hand off to the video dialog rather than stacking it on top: two open
    // Radix dialogs fight over the focus trap and the Escape handler.
    const handleOpenVideo = () => {
        onOpenChange(false);
        setVideoDialogOpen(true);
    };

    return (
        <>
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
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-5">
                        {/* Link — the primary action. A readonly input rather than
                            plain text so the URL stays selectable on platforms
                            where the clipboard API is unavailable. */}
                        <div className="space-y-2">
                            <Label htmlFor="share-prompt-url">Public link</Label>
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
                                    className="absolute top-2 right-2 h-8 w-8 p-0"
                                    onClick={handleCopyEmbed}
                                    aria-label="Copy embed code"
                                >
                                    {embedState === 'copied' ? (
                                        <Check className="h-4 w-4" />
                                    ) : (
                                        <Copy className="h-4 w-4" />
                                    )}
                                </Button>
                            </div>
                        </div>

                        {/* Video — the AI-generated waveform artifact. It can't
                            exist without source audio, so it's hidden entirely for
                            text-only prompts. */}
                        {prompt.record.audioUrl && (
                            <div className="space-y-2">
                                <p className="text-sm font-medium leading-none">Share to social</p>
                                <Button
                                    type="button"
                                    variant="outline"
                                    className="w-full"
                                    onClick={handleOpenVideo}
                                >
                                    <Video className="h-4 w-4 mr-2" />
                                    Generate share video
                                </Button>
                            </div>
                        )}
                    </div>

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

            <ShareVideoDialog
                entityType="prompt"
                entityId={prompt.record.id}
                open={videoDialogOpen}
                onOpenChange={setVideoDialogOpen}
            />
        </>
    );
}
