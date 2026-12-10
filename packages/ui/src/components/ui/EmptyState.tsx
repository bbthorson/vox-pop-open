import React from 'react';
import { LucideIcon } from 'lucide-react';
import { cn } from '../../lib/utils';
import { Button } from './button';

import {
    MicrophoneIllustration,
    QuietInboxIllustration,
    EmptyMessagesIllustration
} from './Illustrations';


type IllustrationType = 'microphone' | 'quietInbox' | 'emptyMessages';

const illustrations: Record<IllustrationType, React.ComponentType<{ className?: string }>> = {
    microphone: MicrophoneIllustration,
    quietInbox: QuietInboxIllustration,
    emptyMessages: EmptyMessagesIllustration,
};

interface EmptyStateProps {
    icon?: LucideIcon;
    illustration?: IllustrationType;
    title: string;
    description: string;
    action?: {
        label: string;
        onClick: () => void;
    };
    className?: string;
}

/**
 * A zero-state placeholder: one of the three hand-authored illustrations (or a
 * Lucide `icon`), a title, a description and an optional action. Never leave a
 * list panel blank. Do not extend the illustration set without new source art.
 */
export function EmptyState({
    icon: Icon,
    illustration,
    title,
    description,
    action,
    className
}: EmptyStateProps) {
    const Illustration = illustration ? illustrations[illustration] : null;

    return (
        <div
            role="status"
            aria-live="polite"
            className={cn(
                'flex flex-col items-center justify-center h-full text-muted-foreground px-8 py-12 animate-fade-in outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded-lg',
                className
            )}

            tabIndex={0}
        >
            {Illustration ? (
                <Illustration className="mb-4" />
            ) : Icon ? (
                <div className="w-20 h-20 rounded-full bg-linear-to-br from-primary/20 to-primary/5 flex items-center justify-center mb-4 animate-scale-in">
                    <Icon className="h-10 w-10 text-primary/60" />
                </div>
            ) : null}
            <h3 className="text-lg font-semibold text-foreground mb-2">{title}</h3>
            <p className="text-sm text-center max-w-sm mb-4">{description}</p>
            {action && (
                <Button onClick={action.onClick} variant="outline" className="mt-2">
                    {action.label}
                </Button>
            )}
        </div>
    );
}
