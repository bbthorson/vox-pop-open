'use client';

import React from 'react';
import { Search, X } from 'lucide-react';
import { Input } from '@vox-pop/ui/components/ui/input';

import { cn } from '@vox-pop/ui/lib/utils';
import { DASHBOARD_CONFIG, FilterType } from '@/config/dashboard';

interface DashboardControlsProps {
    searchQuery: string;
    onSearchChange: (value: string) => void;
    filter: FilterType;
    onFilterChange: (value: FilterType) => void;
    inputRef?: React.RefObject<HTMLInputElement | null>;
}

export function DashboardControls({
    searchQuery,
    onSearchChange,
    filter,
    onFilterChange,
    inputRef,
}: DashboardControlsProps) {
    return (
        <div className="flex items-center justify-between gap-4 px-3 py-1 border-b">
            {/* Search */}
            <div className="relative flex-1">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                    ref={inputRef}
                    type="search"
                    placeholder="Search prompts and replies... (Press '/' to focus)"
                    className="pl-9 pr-9 w-full bg-muted/50"
                    value={searchQuery}
                    onChange={(e) => onSearchChange(e.target.value)}
                />
                {searchQuery && (
                    <button
                        type="button"
                        onClick={() => onSearchChange('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md hover:bg-accent transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        aria-label="Clear search"
                    >
                        <X className="h-4 w-4 text-muted-foreground" />
                    </button>
                )}
            </div>

            {/* Filter Toggles */}
            <div className="flex items-center gap-1 p-1 bg-muted/50 rounded-lg border border-border">
                {DASHBOARD_CONFIG.FILTERS.map((option) => (
                    <button
                        key={option.value}
                        type="button"
                        onClick={() => onFilterChange(option.value)}
                        aria-pressed={filter === option.value}
                        className={cn(
                            "px-3 py-1.5 text-xs font-medium rounded-md transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                            filter === option.value
                                ? "bg-background shadow-sm text-foreground"
                                : "text-muted-foreground hover:bg-background/50 hover:text-foreground"
                        )}
                    >
                        {option.label}
                    </button>
                ))}
            </div>
        </div>
    );
}
