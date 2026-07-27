'use client';

import React, { useState } from 'react';
import type { PromptView } from 'shared/types/views';
import { Archive, Eye } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { PromptActionMenu } from './PromptActionMenu';

interface PromptActionBarProps {
    prompt: PromptView;
    /** Button size variant */
    size?: 'compact' | 'default';
}

/**
 * Shared prompt action buttons: archive/activate toggle plus the share
 * action (delegated to `PromptActionMenu`, which opens `SharePromptDialog`).
 * The Performance tab drives that dialog directly and handles archive/activate
 * via its own detail-pane lifecycle controls — so the share UI is the only
 * piece that lives in both places.
 */
export function PromptActionBar({ prompt, size = 'compact' }: PromptActionBarProps) {
    const queryClient = useQueryClient();
    const authenticatedApi = useAuthenticatedApi();
    const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);

    const isActive = prompt.record.status === 'live';
    const btnSize = size === 'compact' ? 'h-8 w-8' : '';

    const handleToggleStatus = async () => {
        setIsUpdatingStatus(true);
        try {
            const newStatus = isActive ? 'archived' : 'live';
            await authenticatedApi.patchData(`/prompts/${prompt.record.id}/status`, { status: newStatus });

            queryClient.invalidateQueries({ queryKey: ['prompts'] });
            queryClient.invalidateQueries({ queryKey: ['activePrompt'] });
            toast.success(`Prompt ${newStatus === 'live' ? 'activated' : 'archived'}`);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'An error occurred');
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
                title={isActive ? 'Archive Prompt' : 'Activate Prompt'}
                aria-label={isActive ? 'Archive Prompt' : 'Activate Prompt'}
            >
                {isActive ? <Archive className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </Button>

            <PromptActionMenu prompt={prompt} size={size} />
        </div>
    );
}
