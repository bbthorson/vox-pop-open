import React from 'react';
import { Badge } from './Badge';
import { cn } from '@/lib/cn';

export interface StatusBadgeProps {
    status: 'active' | 'archived';
    className?: string;
}

/**
 * Port of `packages/ui/src/components/ui/StatusBadge.tsx`. Used in the
 * `titleBadges` slot of {@link DashboardListRow} on the Prompts and Replies
 * tabs, so its sizing is tuned to sit inline with a `text-sm` title.
 */
const containerClass: Record<StatusBadgeProps['status'], string> = {
    active: 'border-transparent bg-success/10',
    archived: 'border-transparent bg-muted',
};

const textClass: Record<StatusBadgeProps['status'], string> = {
    active: 'text-success',
    archived: 'text-muted-foreground',
};

const label: Record<StatusBadgeProps['status'], string> = {
    active: 'Active',
    archived: 'Archived',
};

export function StatusBadge({ status, className }: StatusBadgeProps) {
    return (
        <Badge
            variant="secondary"
            className={cn('py-0', containerClass[status], className)}
            textClassName={cn('text-[10px] uppercase tracking-wider', textClass[status])}
        >
            {label[status]}
        </Badge>
    );
}
