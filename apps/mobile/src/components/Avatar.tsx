import React, { useState } from 'react';
import { Image } from 'expo-image';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { cn } from '@/lib/cn';
import { Text, View } from '@/tw';

export interface AvatarProps {
    /** Remote avatar URL. Falls back to initials when absent or on load failure. */
    uri?: string | null;
    /** Handle or display name the initials come from. */
    name?: string | null;
    /** Diameter in px. Also drives the initials' type scale. */
    size?: number;
    className?: string;
    testID?: string;
}

/**
 * Port of `packages/ui/src/components/ui/avatar.tsx`, collapsed from Radix's
 * three-part `Avatar`/`AvatarImage`/`AvatarFallback` composition into one
 * component.
 *
 * The split exists on web because Radix coordinates the image's load state
 * across the parts. Here the state is a single `hasError` boolean, and every
 * call site in `apps/web` uses all three parts together anyway — so the
 * compound API would be ceremony around a component that is always assembled
 * the same way.
 *
 * `getInitials` is imported from `@vox-pop/ui` rather than reimplemented: it is
 * a pure leaf and one of the five modules the import firewall allows through
 * (README.md § Import firewall). Sharing it is what keeps a person's initials
 * identical on both surfaces.
 */
export function Avatar({ uri, name, size = 40, className, testID }: AvatarProps) {
    const [hasError, setHasError] = useState(false);
    const showImage = uri != null && uri !== '' && !hasError;

    return (
        <View
            testID={testID}
            // Diameter is a prop, not a class: sizes here come from layout
            // decisions at the call site (40 in a list row, 96 on a detail
            // header), and `rounded-full` needs a radius that tracks whatever
            // that number is.
            style={{ width: size, height: size, borderRadius: size / 2 }}
            className={cn('items-center justify-center overflow-hidden bg-muted', className)}
        >
            {showImage ? (
                <Image
                    source={{ uri }}
                    style={{ width: size, height: size }}
                    contentFit="cover"
                    // Silent fallback rather than a broken-image box. A dead
                    // avatar URL is common (a PDS blob that moved, a
                    // rate-limited CDN) and is not worth surfacing as an error.
                    onError={() => setHasError(true)}
                    accessibilityLabel={name ?? undefined}
                />
            ) : (
                <Text
                    className="font-medium text-muted-foreground"
                    style={{ fontSize: Math.round(size * 0.4) }}
                >
                    {getInitials(name)}
                </Text>
            )}
        </View>
    );
}
