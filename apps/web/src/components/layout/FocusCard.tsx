import React from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';
import { cn } from '@vox-pop/ui/lib/utils';

const sizeStyles = {
  compact: "max-w-lg md:max-w-xl",
  default: "max-w-xl md:max-w-2xl",
} as const;

interface FocusCardProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  title?: string;
  description?: string;
  showCloseButton?: boolean;
  closeHref?: string;
  size?: keyof typeof sizeStyles;
  className?: string;
}

/**
 * A centered card component for focus/distraction-free pages.
 * Provides title, description, and optional close button.
 * Used inside (focus) route layout for content like login, settings, onboarding.
 */
export default function FocusCard({
  children,
  title,
  description,
  showCloseButton = false,
  closeHref = '/',
  size = 'default',
  className,
  ...props
}: FocusCardProps) {
  return (
    <div className="flex-grow flex flex-col items-center justify-start md:justify-center p-4 pt-12 sm:p-8 relative">

      {/* Escape Hatch */}
      {showCloseButton && (
        <Button
          variant="ghost"
          size="icon"
          className="absolute top-4 right-4 md:top-8 md:right-8 opacity-70 hover:opacity-100 transition-opacity z-10"
          asChild
        >
          <Link href={closeHref}>
            <X className="h-6 w-6" />
            <span className="sr-only">Close</span>
          </Link>
        </Button>
      )}

      {/* Deliberately NO `transition-all` here. No caller changes `size` after
          mount, so it never animated the max-width it was presumably added for
          — what it did animate was every incidental box change, so the card
          visibly lagged behind children that resize themselves (the record dot
          on /prompts/new morphs 22rem → size-40, and that dot owns its own
          `transition-[width,height]`). Keep motion on the element that moves. */}
      <div
        className={cn("w-full space-y-8", sizeStyles[size], className)}
        {...props}
      >
        {/* Header Block */}
        {(title || description) && (
          <div className="text-center space-y-2">
            {title && (
              <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-foreground">
                {title}
              </h1>
            )}
            {description && (
              <p className="text-lg text-muted-foreground max-w-md mx-auto">
                {description}
              </p>
            )}
          </div>
        )}

        {/* Content Slot */}
        <div className="w-full">
          {children}
        </div>
      </div>
    </div>
  );
}
