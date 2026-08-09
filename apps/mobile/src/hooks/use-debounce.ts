import { useEffect, useState } from 'react';

/**
 * Trailing-edge debounce of a value.
 *
 * Same implementation as `apps/web/src/hooks/use-debounce.ts` — a copy rather
 * than an import because that module lives under `apps/web`, which mobile
 * cannot reach, and eight lines of `setTimeout` is not worth a shared package.
 *
 * On a phone this earns more than it does on web: every keystroke in the inbox
 * search box would otherwise be a request over cellular, and the BFF's search
 * route is a bounded scan (not an index) on the other end of it.
 */
export function useDebounce<T>(value: T, delay: number): T {
    const [debouncedValue, setDebouncedValue] = useState(value);

    useEffect(() => {
        const handle = setTimeout(() => setDebouncedValue(value), delay);
        return () => clearTimeout(handle);
    }, [value, delay]);

    return debouncedValue;
}
