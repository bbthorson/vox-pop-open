'use client';

import React, { useState } from 'react';
import type { PromptView } from 'shared/types/views';
import { Link as LinkIcon, Code as CodeIcon, Copy, Check, Share2, Video } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@vox-pop/ui/components/ui/dialog';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@vox-pop/ui/components/ui/dropdown-menu';
import { toast } from 'sonner';
import { ShareVideoDialog } from './ShareVideoDialog';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import { TIMING } from '@/config/timing';

interface PromptActionMenuProps {
    prompt: PromptView;
    /** Button size variant — matches the host bar's sizing. */
    size?: 'compact' | 'default';
}

/**
 * Share dropdown for a prompt: Copy Link / Embed Code / Share Video (last
 * shown only when `audioUrl` is set). Owns the embed + video dialogs.
 *
 * Extracted from `PromptActionBar` so the Performance tab's per-row action
 * menu can reuse the same flow without dragging in the archive/activate
 * lifecycle button (which Performance handles via the detail pane).
 */
export function PromptActionMenu({ prompt, size = 'compact' }: PromptActionMenuProps) {
    const [copiedLink, setCopiedLink] = useState(false);
    const [copiedEmbed, setCopiedEmbed] = useState(false);
    const [embedDialogOpen, setEmbedDialogOpen] = useState(false);
    const [videoDialogOpen, setVideoDialogOpen] = useState(false);

    const btnSize = size === 'compact' ? 'h-8 w-8' : '';

    const getPublicUrl = () => {
        const handle = prompt.author?.handle || prompt.author?.id || '';
        const cleanHandle = handle.replace(/^@/, '');
        // Public capture pages live on apps/public (the prompts. host), not the
        // inbox origin this dashboard runs on — so use the configured public base
        // rather than window.location.origin. `/@handle` matches the canonical
        // public URL format shown elsewhere (apps/public strips the @).
        return `${APP_CONFIG.PUBLIC_BASE_URL}/@${cleanHandle}/${prompt.record.id}`;
    };

    const getEmbedCode = () => {
        const handle = prompt.author?.handle || prompt.author?.id || '';
        const cleanHandle = handle.replace(/^@/, '');
        // widget.js AND the embedded prompt page are served by apps/public (the
        // prompts. host), not the inbox origin this dashboard runs on — widget.js
        // derives its iframe target from its own <script src> origin, so pointing
        // the script at PUBLIC_BASE_URL makes the iframe load from there too.
        // Defense-in-depth: handles and IDs are validated upstream to safe
        // character sets, but the embed snippet is copy-pasted into arbitrary
        // third-party HTML, so escape the attribute values regardless.
        return `<script src="${APP_CONFIG.PUBLIC_BASE_URL}/${APP_CONFIG.WIDGET_SCRIPT}" defer></script>\n<${APP_CONFIG.WIDGET_TAG} handle="${escapeAttr(cleanHandle)}" prompt-id="${escapeAttr(prompt.record.id)}"></${APP_CONFIG.WIDGET_TAG}>`;
    };

    const copyToClipboard = async (text: string, setCopied: (val: boolean) => void) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            toast.success('Copied to clipboard');
            setTimeout(() => setCopied(false), TIMING.TOAST_RESET);
        } catch (err) {
            console.error('Failed to copy:', err);
            toast.error('Failed to copy');
        }
    };

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button
                        variant="ghost"
                        size="icon"
                        className={btnSize}
                        title="Share"
                        aria-label="Share prompt"
                    >
                        <Share2 className="h-4 w-4" />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => copyToClipboard(getPublicUrl(), setCopiedLink)}>
                        {copiedLink ? <Check className="h-4 w-4 mr-2" /> : <LinkIcon className="h-4 w-4 mr-2" />}
                        Copy Link
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setEmbedDialogOpen(true)}>
                        <CodeIcon className="h-4 w-4 mr-2" />
                        Embed Code
                    </DropdownMenuItem>
                    {prompt.record.audioUrl && (
                        <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={() => setVideoDialogOpen(true)}>
                                <Video className="h-4 w-4 mr-2" />
                                Share Video
                            </DropdownMenuItem>
                        </>
                    )}
                </DropdownMenuContent>
            </DropdownMenu>

            <Dialog open={embedDialogOpen} onOpenChange={setEmbedDialogOpen}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Embed Prompt</DialogTitle>
                        <DialogDescription>Copy this code to embed your prompt on another website.</DialogDescription>
                    </DialogHeader>
                    <div className="relative">
                        <pre className="p-4 rounded-lg bg-secondary text-xs overflow-x-auto whitespace-pre-wrap break-all max-h-40 overflow-y-auto">
                            {getEmbedCode()}
                        </pre>
                        <Button
                            size="sm"
                            variant="secondary"
                            className="absolute top-2 right-2 h-8 w-8 p-0"
                            onClick={() => copyToClipboard(getEmbedCode(), setCopiedEmbed)}
                            aria-label="Copy embed code"
                        >
                            {copiedEmbed ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                        </Button>
                    </div>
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

function escapeAttr(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}
