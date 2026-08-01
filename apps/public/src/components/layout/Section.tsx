import React from 'react';
import { cn } from '@/lib/utils';

export interface SectionProps extends React.HTMLAttributes<HTMLElement> {
  variant?: 'default' | 'muted' | 'accent';
  border?: boolean;
}

export function Section({ className, variant = 'default', border = false, children, ...props }: SectionProps) {
  return (
    <section
      className={cn(
        'py-12 md:py-20',
        variant === 'muted' && 'bg-muted/30',
        variant === 'accent' && 'bg-accent/50',
        border && 'border-b border-border',
        className
      )}
      {...props}
    >
      {children}
    </section>
  );
}
