import React from 'react';
import { cn } from '@/lib/utils';

export interface ContainerProps extends React.HTMLAttributes<HTMLDivElement> {
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'full';
}

const sizeClasses = {
  sm: 'max-w-3xl',
  md: 'max-w-5xl',
  lg: 'max-w-7xl',
  xl: 'max-w-[90rem]',
  full: 'max-w-full',
};

export function Container({ className, size = 'lg', children, ...props }: ContainerProps) {
  return (
    <div className={cn('mx-auto w-full px-4 md:px-6', sizeClasses[size], className)} {...props}>
      {children}
    </div>
  );
}
