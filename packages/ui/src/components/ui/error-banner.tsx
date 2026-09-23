import React from 'react';
import { Button } from './button';
import { cn } from '../../lib/utils';

interface ErrorBannerProps {
  message: string;
  onRetry?: () => void;
  className?: string;
}

export const ErrorBanner: React.FC<ErrorBannerProps> = ({ message, onRetry, className }) => (
  <div className={cn('bg-destructive/10 border border-destructive/20 text-destructive text-center p-4 rounded-xl text-base my-4 flex flex-col items-center gap-3', className)} aria-live="assertive">
    <span>{message}</span>
    {onRetry && (
      <Button size="sm" variant="outline" onClick={onRetry} className="border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive">
        Try Again
      </Button>
    )}
  </div>
);