/**
 * Toasts — the mobile replacement for `sonner` (DOM-only, so it can never ship
 * here).
 *
 * The API is deliberately `toast.success(msg)` / `toast.error(msg)`, matching
 * sonner's, because the web mutation hooks this app ports call `toast.*`
 * directly inside `onError`/`onSuccess`. Keeping the shape means those hooks
 * port verbatim instead of being rewritten around a different notifier.
 *
 * `toast` is a MODULE-LEVEL singleton rather than a context value for the same
 * reason `src/auth/token-provider.ts` is: the call sites are React Query
 * callbacks and plain modules, where there is no component to read a context
 * from. `<ToastHost />` is the render half and mounts once in AppProviders.
 */

import { useEffect, useSyncExternalStore } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlertCircle, CheckCircle2, Info } from 'lucide-react-native';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, Text, View } from '@/tw';

export type ToastVariant = 'success' | 'error' | 'message';

export interface ToastItem {
    id: number;
    variant: ToastVariant;
    text: string;
}

/** How long a toast stays up. Errors linger — they carry information to act on. */
const DURATION_MS: Record<ToastVariant, number> = {
    success: 3000,
    message: 3000,
    error: 5000,
};

/** Cap the stack so a burst of failures can't cover the screen. */
const MAX_VISIBLE = 3;

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function emit(): void {
    for (const listener of listeners) listener();
}

function dismiss(id: number): void {
    const timer = timers.get(id);
    if (timer) {
        clearTimeout(timer);
        timers.delete(id);
    }
    items = items.filter((item) => item.id !== id);
    emit();
}

function push(variant: ToastVariant, text: string): number {
    const id = nextId++;
    // Drop the oldest rather than the newest: the most recent message is the one
    // describing what the user just did.
    items = [...items, { id, variant, text }].slice(-MAX_VISIBLE);
    timers.set(
        id,
        setTimeout(() => dismiss(id), DURATION_MS[variant]),
    );
    emit();
    return id;
}

export const toast = {
    success: (text: string) => push('success', text),
    error: (text: string) => push('error', text),
    message: (text: string) => push('message', text),
    dismiss,
};

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** `items` is replaced (never mutated) on every change, so identity is a valid snapshot. */
const getSnapshot = (): ToastItem[] => items;

const ICONS: Record<ToastVariant, typeof Info> = {
    success: CheckCircle2,
    error: AlertCircle,
    message: Info,
};

/**
 * Mounted once, above the navigator, by AppProviders. Renders nothing until
 * something is queued, so it costs a subscription and no layout.
 */
export function ToastHost(): React.ReactElement | null {
    const queued = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const insets = useSafeAreaInsets();
    const colors = useThemeColors();

    // Clear pending timers if the host ever unmounts (fast refresh, sign-out
    // teardown) so they don't fire against a store nobody is rendering.
    useEffect(() => {
        return () => {
            for (const timer of timers.values()) clearTimeout(timer);
            timers.clear();
            items = [];
        };
    }, []);

    if (queued.length === 0) return null;

    return (
        <View
            // `box-none` lets touches through the container while still letting
            // each toast be tapped to dismiss.
            pointerEvents="box-none"
            className="absolute inset-x-0 bottom-0 gap-2 px-4"
            style={{ paddingBottom: insets.bottom + 16 }}
        >
            {queued.map((item) => {
                const Icon = ICONS[item.variant];
                const tint =
                    item.variant === 'success'
                        ? colors.success
                        : item.variant === 'error'
                          ? colors.destructive
                          : colors.mutedForeground;

                return (
                    <Pressable
                        key={item.id}
                        accessibilityRole="alert"
                        onPress={() => dismiss(item.id)}
                        className="flex-row items-center gap-3 rounded-xl border border-border bg-popover px-4 py-3"
                    >
                        <Icon color={tint} size={20} />
                        <Text className="flex-1 text-base text-popover-foreground">{item.text}</Text>
                    </Pressable>
                );
            })}
        </View>
    );
}
