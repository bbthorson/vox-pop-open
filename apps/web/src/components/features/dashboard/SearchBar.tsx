'use client';

import { memo } from 'react';
import { Search, X } from 'lucide-react';

interface SearchBarProps {
    value: string;
    onChange: (value: string) => void;
    onClose: () => void;
    isSearching?: boolean;
    resultCount?: number;
}

export const SearchBar = memo(function SearchBar({
    value,
    onChange,
    onClose,
    isSearching,
    resultCount,
}: SearchBarProps) {
    return (
        <div className="px-4 py-2 border-b border-border/50 bg-background">
            <div className="relative">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <input
                    type="text"
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    placeholder="Search transcriptions..."
                    className="w-full pl-9 pr-8 py-1.5 text-sm bg-secondary/30 border border-border/50 rounded-md focus:outline-none focus:ring-2 focus:ring-ring focus:border-transparent"
                    autoFocus
                />
                <button
                    type="button"
                    onClick={() => {
                        onChange('');
                        onClose();
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-accent text-muted-foreground cursor-pointer"
                    aria-label="Close search"
                >
                    <X className="h-3.5 w-3.5" />
                </button>
            </div>
            {value.length >= 2 && (
                <p className="text-xs text-muted-foreground mt-1">
                    {isSearching ? 'Searching...' : `${resultCount ?? 0} results`}
                </p>
            )}
        </div>
    );
});
