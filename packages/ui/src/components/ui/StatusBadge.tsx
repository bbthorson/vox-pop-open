import React from 'react';
import { Badge } from './badge';
import { META_LABEL_CLASS } from './meta-label';
import { cn } from '../../lib/utils';

interface StatusBadgeProps {
    status: 'active' | 'archived' | 'unlisted';
    className?: string;
}

// The MetaLabel treatment at `text-2xs`, so a status reads as the same kind of
// text as the section labels around it.
const baseClass = cn(META_LABEL_CLASS, 'text-2xs py-0 shrink-0');

const variantClass: Record<StatusBadgeProps['status'], string> = {
    active: 'bg-success/10 text-success hover:bg-success/20 border-transparent',
    archived: 'bg-muted text-muted-foreground hover:bg-muted/80 border-transparent',
    // Same quiet treatment as archived: both mean "not on your profile", and
    // neither is a warning.
    unlisted: 'bg-muted text-muted-foreground hover:bg-muted/80 border-transparent',
};

const label: Record<StatusBadgeProps['status'], string> = {
    active: 'Active',
    archived: 'Archived',
    unlisted: 'Unlisted',
};

export function StatusBadge({ status, className }: StatusBadgeProps) {
    return (
        <Badge variant="secondary" className={cn(baseClass, variantClass[status], className)}>
            {label[status]}
        </Badge>
    );
}
