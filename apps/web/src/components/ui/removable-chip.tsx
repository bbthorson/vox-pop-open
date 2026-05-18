'use client';

import React from 'react';
import { X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

interface RemovableChipProps {
    label: string;
    onRemove: () => void;
    ariaLabel?: string;
    className?: string;
}

/**
 * A `Badge`-derived chip that the user can dismiss. Used for active-filter
 * chips in list panels. Establishes a shared pattern so chips look identical
 * to other badges (same height, radius, type scale).
 */
export function RemovableChip({ label, onRemove, ariaLabel, className }: RemovableChipProps) {
    return (
        <button
            type="button"
            onClick={onRemove}
            aria-label={ariaLabel ?? `Clear ${label}`}
            title={ariaLabel ?? `Clear ${label}`}
            className={cn('focus:outline-none focus:ring-2 focus:ring-ring rounded-full', className)}
        >
            <Badge variant="secondary" className="cursor-pointer gap-1 pr-1.5 hover:bg-secondary/70">
                {label}
                <X className="h-3 w-3" />
            </Badge>
        </button>
    );
}
