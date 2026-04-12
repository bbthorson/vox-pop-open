'use client';

import React from 'react';
import { Share2 } from 'lucide-react';
import { Button } from './button';
import { useToast } from '@/hooks/use-toast';

interface ShareButtonProps {
    title: string;
    text: string;
    url: string;
    variant?: 'default' | 'outline' | 'ghost' | 'secondary' | 'link';
    size?: 'default' | 'sm' | 'lg' | 'icon';
    className?: string;
    showText?: boolean;
}

export function ShareButton({
    title,
    text,
    url,
    variant = 'outline',
    size = 'sm',
    className,
    showText = true
}: ShareButtonProps) {
    const { toast } = useToast();

    const handleShare = async (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();

        const shareData = { title, text, url };

        if (navigator.share && navigator.canShare && navigator.canShare(shareData)) {
            try {
                await navigator.share(shareData);
            } catch (err) {
                if ((err as Error).name !== 'AbortError') {
                    console.error('[ShareButton] Error sharing:', err);
                }
            }
        } else {
            // Fallback: Copy to clipboard
            try {
                await navigator.clipboard.writeText(url);
                toast({
                    title: 'Link copied!',
                    description: 'The link has been copied to your clipboard.',
                });
            } catch (err) {
                console.error('[ShareButton] Failed to copy:', err);
                toast({
                    title: 'Failed to share',
                    description: 'Could not copy link to clipboard.',
                    variant: 'destructive',
                });
            }
        }
    };

    return (
        <Button
            variant={variant}
            size={size}
            onClick={handleShare}
            className={className}
        >
            <Share2 className="h-4 w-4 mr-2" />
            {showText && "Share"}
        </Button>
    );
}
