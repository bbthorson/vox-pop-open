'use client';

import React, { useState } from 'react';
import type { PromptView } from 'shared/types';
import { Link as LinkIcon, Code as CodeIcon, Copy, Check, Archive, Eye, Share2, Video } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast } from 'sonner';
import { ShareVideoDialog } from './ShareVideoDialog';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';
import { APP_CONFIG } from '@/config/app';
import { TIMING } from '@/config/timing';
interface PromptActionBarProps {
    prompt: PromptView;
    /** Button size variant */
    size?: 'compact' | 'default';
}

/**
 * Shared prompt action buttons: archive/activate and share dropdown.
 */
export function PromptActionBar({ prompt, size = 'compact' }: PromptActionBarProps) {
    const queryClient = useQueryClient();
    const { authenticatedApi } = useAuth();
    const [copiedLink, setCopiedLink] = useState(false);
    const [copiedEmbed, setCopiedEmbed] = useState(false);
    const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
    const [embedDialogOpen, setEmbedDialogOpen] = useState(false);
    const [videoDialogOpen, setVideoDialogOpen] = useState(false);

    const isActive = prompt.record.status === 'live';
    const btnSize = size === 'compact' ? 'h-8 w-8' : '';

    const getPublicUrl = () => {
        const handle = prompt.author?.handle || prompt.author?.id;
        const cleanHandle = handle.replace(/^@/, '');
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        return `${origin}/${cleanHandle}/${prompt.record.id}`;
    };

    const getEmbedCode = () => {
        const handle = prompt.author?.handle || prompt.author?.id;
        const cleanHandle = handle.replace(/^@/, '');
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        return `<script src="${origin}/${APP_CONFIG.WIDGET_SCRIPT}" defer></script>\n<${APP_CONFIG.WIDGET_TAG} handle="${cleanHandle}" prompt-id="${prompt.record.id}"></${APP_CONFIG.WIDGET_TAG}>`;
    };

    const copyToClipboard = async (text: string, setCopied: (val: boolean) => void) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            toast.success("Copied to clipboard");
            setTimeout(() => setCopied(false), TIMING.TOAST_RESET);
        } catch (err) {
            console.error('Failed to copy:', err);
            toast.error("Failed to copy");
        }
    };

    const handleToggleStatus = async () => {
        setIsUpdatingStatus(true);
        try {
            const newStatus = isActive ? 'archived' : 'live';
            await authenticatedApi.patch(`/prompts/${prompt.record.id}/status`, { status: newStatus });

            queryClient.invalidateQueries({ queryKey: ['prompts'] });
            queryClient.invalidateQueries({ queryKey: ['activePrompt'] });
            toast.success(`Prompt ${newStatus === 'live' ? 'activated' : 'archived'}`);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "An error occurred");
        } finally {
            setIsUpdatingStatus(false);
        }
    };

    return (
        <div className="flex items-center gap-1">
            <Button
                variant="ghost"
                size="icon"
                className={btnSize}
                onClick={handleToggleStatus}
                disabled={isUpdatingStatus}
                title={isActive ? "Archive Prompt" : "Activate Prompt"}
                aria-label={isActive ? "Archive Prompt" : "Activate Prompt"}
            >
                {isActive ? <Archive className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </Button>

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

            {/* Embed code dialog (triggered from dropdown) */}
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

            {/* Video generation dialog (triggered from Share dropdown) */}
            <ShareVideoDialog
                entityType="prompt"
                entityId={prompt.record.id}
                open={videoDialogOpen}
                onOpenChange={setVideoDialogOpen}
            />
        </div>
    );
}
