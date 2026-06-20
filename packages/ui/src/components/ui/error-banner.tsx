import React from 'react';
import { Button } from './button';
import { cn } from '../../lib/utils';

interface ErrorBannerProps {
  message: string;
  onRetry?: () => void;
  className?: string;
}

export const ErrorBanner: React.FC<ErrorBannerProps> = ({ message, onRetry, className }) => (
  <div className={cn('bg-error/10 border border-error/20 text-error text-center p-4 rounded-xl text-base my-4 flex flex-col items-center gap-3', className)} aria-live="assertive">
    <span>{message}</span>
    {onRetry && (
      <Button size="sm" variant="outline" onClick={onRetry} className="border-error/50 text-error hover:bg-error/10 hover:text-error">
        Try Again
      </Button>
    )}
  </div>
);