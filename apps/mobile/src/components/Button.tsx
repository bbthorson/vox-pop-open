import React from 'react';
import { ActivityIndicator } from 'react-native';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, Text } from '@/tw';

export type ButtonVariant =
    | 'default'
    | 'destructive'
    | 'outline'
    | 'secondary'
    | 'ghost'
    | 'link';
export type ButtonSize = 'default' | 'sm' | 'lg' | 'icon';

export interface ButtonProps {
    variant?: ButtonVariant;
    size?: ButtonSize;
    onPress?: () => void;
    disabled?: boolean;
    isLoading?: boolean;
    /** Rendered before the label. Give lucide icons an explicit `color`. */
    icon?: React.ReactNode;
    accessibilityLabel?: string;
    testID?: string;
    className?: string;
    /** Extra classes for the label. Text colour belongs here — see {@link Badge}. */
    textClassName?: string;
    children?: React.ReactNode;
}

/**
 * Port of `packages/ui/src/components/ui/button.tsx`.
 *
 * **Dropped:** `asChild`/Radix `Slot` — composition-by-prop-forwarding has no
 * use here, since a button that navigates is `onPress={() => router.push(…)}`.
 * Also dropped are the hover/translate/shadow transitions: React Native has no
 * hover, and animating a shadow per-press is a lot of work for a control that
 * already gets `active:` feedback.
 *
 * **Kept:** the variant/size matrix and the token choices, so a class list
 * copied off an `apps/web` button lands on the same colours here.
 */
const containerVariants: Record<ButtonVariant, string> = {
    default: 'bg-primary active:bg-primary/90',
    destructive: 'bg-destructive active:bg-destructive/90',
    outline: 'border-2 border-input bg-background active:bg-primary/5',
    secondary: 'bg-secondary active:bg-secondary/80',
    ghost: 'active:bg-primary/10',
    link: '',
};

const textVariants: Record<ButtonVariant, string> = {
    default: 'text-primary-foreground',
    destructive: 'text-destructive-foreground',
    outline: 'text-foreground',
    secondary: 'text-secondary-foreground',
    ghost: 'text-foreground',
    link: 'text-primary underline',
};

const sizeVariants: Record<ButtonSize, string> = {
    default: 'h-12 px-6 py-3',
    sm: 'h-10 px-4',
    lg: 'h-14 px-8',
    icon: 'h-12 w-12 px-0',
};

const textSizeVariants: Record<ButtonSize, string> = {
    default: 'text-sm',
    sm: 'text-sm',
    lg: 'text-base',
    icon: 'text-sm',
};

/**
 * The spinner tint per variant. `ActivityIndicator` takes a colour string, not
 * a className, which is exactly the case `useThemeColors()` exists for.
 */
function spinnerTint(
    variant: ButtonVariant,
    colors: ReturnType<typeof useThemeColors>,
): string {
    switch (variant) {
        case 'default':
            return colors.primaryForeground;
        case 'destructive':
            return colors.destructiveForeground;
        case 'secondary':
            return colors.secondaryForeground;
        case 'link':
            return colors.primary;
        default:
            return colors.foreground;
    }
}

export function Button({
    variant = 'default',
    size = 'default',
    onPress,
    disabled,
    isLoading,
    icon,
    accessibilityLabel,
    testID,
    className,
    textClassName,
    children,
}: ButtonProps) {
    const colors = useThemeColors();
    // Matches web: a loading button is not pressable. Without this the handler
    // fires again on a double-tap and submits twice.
    const isDisabled = disabled === true || isLoading === true;

    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
            accessibilityState={{ disabled: isDisabled, busy: isLoading === true }}
            disabled={isDisabled}
            onPress={onPress}
            testID={testID}
            className={cn(
                'flex-row items-center justify-center gap-2 rounded-xl',
                sizeVariants[size],
                containerVariants[variant],
                isDisabled && 'opacity-50',
                className,
            )}
        >
            {isLoading === true ? (
                <ActivityIndicator size="small" color={spinnerTint(variant, colors)} />
            ) : (
                icon
            )}
            {/* `children` may be a string or a node. Wrapping in <Text> is
                correct for the former and harmless for the latter only if the
                node is text-like, which is the same contract web's <button>
                has for its label. */}
            {children != null && (
                <Text
                    className={cn(
                        'font-medium',
                        textSizeVariants[size],
                        textVariants[variant],
                        textClassName,
                    )}
                    numberOfLines={1}
                >
                    {children}
                </Text>
            )}
        </Pressable>
    );
}

/**
 * A button whose whole content is an icon. Split out rather than expressed as
 * `size="icon"` with a bare child so the accessibility label is required by
 * the type — an icon-only control with no label is invisible to TalkBack.
 */
export function IconButton({
    accessibilityLabel,
    icon,
    ...props
}: Omit<ButtonProps, 'children' | 'size' | 'icon' | 'textClassName'> & {
    accessibilityLabel: string;
    icon: React.ReactNode;
}) {
    return (
        <Button {...props} size="icon" accessibilityLabel={accessibilityLabel} icon={icon} />
    );
}
