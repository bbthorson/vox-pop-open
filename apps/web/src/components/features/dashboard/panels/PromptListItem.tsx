import React, { memo } from 'react';
import type { PromptView } from 'shared/types/views';
import { StatusBadge } from '@vox-pop/ui/components/ui/StatusBadge';
import { DashboardListRow } from '@/components/layout/DashboardListRow';
import { formatRelative } from '@vox-pop/ui/lib/utils/format-relative';

interface PromptListItemProps {
    prompt: PromptView;
    isActive: boolean;
    onSelect: (prompt: PromptView) => void;
}

export const PromptListItem = memo(function PromptListItem({
    prompt,
    isActive,
    onSelect
}: PromptListItemProps) {
    const replyCount = prompt.replyCount ?? 0;
    const isArchived = prompt.record.status === 'archived';
    const createdLabel = formatRelative(prompt.record.createdAt);

    return (
        <DashboardListRow
            isSelected={isActive}
            onSelect={() => onSelect(prompt)}
            emphasis={isArchived ? 'subtle' : 'default'}
            title={prompt.record.title || '(untitled)'}
            titleBadges={isArchived ? <StatusBadge status="archived" /> : null}
            metaLine={
                <span className="flex items-center gap-3">
                    {replyCount > 0 && (
                        <span>{replyCount} {replyCount === 1 ? 'reply' : 'replies'}</span>
                    )}
                    {createdLabel && (
                        <>
                            {replyCount > 0 && <span aria-hidden="true">·</span>}
                            <span>{createdLabel}</span>
                        </>
                    )}
                </span>
            }
        />
    );
});
