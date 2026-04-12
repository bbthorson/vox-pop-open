'use client';

import React, { useRef, useEffect, useState } from 'react';
import { Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

interface HeaderSearchBarProps {
  value: string;
  onChange: (value: string) => void;
}

export function HeaderSearchBar({ value, onChange }: HeaderSearchBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [mobileOpen, setMobileOpen] = useState(false);

  // "/" keyboard shortcut to focus search
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement).tagName)) {
        e.preventDefault();
        inputRef.current?.focus();
        setMobileOpen(true);
      }
      if (e.key === 'Escape' && document.activeElement === inputRef.current) {
        inputRef.current?.blur();
        if (!value) setMobileOpen(false);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [value]);

  return (
    <>
      {/* Desktop: always-visible search bar */}
      <div className="relative hidden md:block flex-1 max-w-sm">
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
        <Input
          ref={inputRef}
          type="search"
          size="sm"
          placeholder="Search... ( / )"
          className="pl-9 pr-9 bg-muted/50 border-transparent focus-visible:border-border"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded-md hover:bg-accent transition-colors"
            aria-label="Clear search"
          >
            <X className="h-3.5 w-3.5 text-muted-foreground" />
          </button>
        )}
      </div>

      {/* Mobile: icon toggle that expands to full search */}
      <div className="md:hidden flex items-center">
        {mobileOpen ? (
          <div className="relative flex items-center">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
            <Input
              type="search"
              size="sm"
              autoFocus
              placeholder="Search..."
              className="pl-9 pr-9 w-44 bg-muted/50 border-transparent focus-visible:border-border"
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onBlur={() => { if (!value) setMobileOpen(false); }}
            />
            <button
              type="button"
              onClick={() => { onChange(''); setMobileOpen(false); }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded-md hover:bg-accent transition-colors"
              aria-label="Close search"
            >
              <X className="h-3.5 w-3.5 text-muted-foreground" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className={cn(
              "p-2 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition-colors",
            )}
            aria-label="Open search"
          >
            <Search className="h-5 w-5" />
          </button>
        )}
      </div>
    </>
  );
}
