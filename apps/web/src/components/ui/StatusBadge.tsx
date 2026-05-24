import React from 'react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

interface StatusBadgeProps {
    status: 'active' | 'archived';
    className?: string;
}

const baseClass = 'text-[10px] uppercase tracking-wider py-0 flex-shrink-0';

const variantClass: Record<StatusBadgeProps['status'], string> = {
    active: 'bg-success/10 text-success hover:bg-success/20 border-transparent',
    archived: '',
};

const label: Record<StatusBadgeProps['status'], string> = {
    active: 'Active',
    archived: 'Archived',
};

export function StatusBadge({ status, className }: StatusBadgeProps) {
    return (
        <Badge variant="secondary" className={cn(baseClass, variantClass[status], className)}>
            {label[status]}
        </Badge>
    );
}
