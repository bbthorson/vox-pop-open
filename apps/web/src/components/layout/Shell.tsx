import React from 'react';
import { cn } from '@vox-pop/ui/lib/utils';

interface ShellProps {
  children: React.ReactNode;
  variant?: 'default' | 'public' | 'dashboard' | 'focus';
  className?: string;
}

/**
 * Base shell component that provides consistent layout structure.
 * Toaster is handled by ClientProviders at the root level.
 */
export default function Shell({
  children,
  variant = 'default',
  className
}: ShellProps) {
  return (
    <div 
      data-testid="layout-shell"
      className={cn(
      "min-h-dvh font-sans antialiased flex flex-col",
      // Focus Variant: Premium gradient background
      variant === 'focus' && "bg-gradient-to-b from-background to-secondary/30",
      // Dashboard Variant: Standard background, full height (dvh accounts for mobile URL bar)
      variant === 'dashboard' && "bg-background h-dvh overflow-hidden",
      // Public Variant: Standard background
      variant === 'public' && "bg-background",
      className
    )}>
      {children}
    </div>
  );
}
