/**
 * Compact "X ago" formatter for dashboard rows.
 *
 * Accepts the grab-bag of timestamp shapes that surface through
 * `PromptView` / `ReplyView` / Firestore boundary types: Date, ISO
 * string, raw number, or the various Firestore Timestamp serializations
 * (`{ seconds }`, `{ _seconds }`, `toMillis()`, `toDate()`).
 *
 * Returns `null` when the input doesn't parse — callers supply their
 * own fallback string ("No replies yet", "—", etc.) rather than having
 * a fallback baked into the helper.
 */
export function tsMs(v: unknown): number {
    if (!v) return 0;
    if (v instanceof Date) {
        const t = v.getTime();
        return Number.isFinite(t) ? t : 0;
    }
    if (typeof v === 'number') {
        return Number.isFinite(v) ? v : 0;
    }
    if (typeof v === 'string') {
        const t = new Date(v).getTime();
        return Number.isFinite(t) ? t : 0;
    }
    if (typeof v === 'object') {
        const t = v as { seconds?: number; _seconds?: number; toMillis?: () => number; toDate?: () => Date };
        if (typeof t.toMillis === 'function') return t.toMillis();
        if (typeof t.toDate === 'function') return t.toDate().getTime();
        if (typeof t.seconds === 'number') return t.seconds * 1000;
        if (typeof t._seconds === 'number') return t._seconds * 1000;
    }
    return 0;
}

export function formatRelative(v: unknown): string | null {
    const ms = tsMs(v);
    if (!ms) return null;
    const diffMs = Date.now() - ms;
    const minutes = Math.floor(diffMs / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    const weeks = Math.floor(days / 7);
    if (weeks < 4) return `${weeks}w ago`;
    const months = Math.floor(days / 30);
    if (months < 12) return `${months}mo ago`;
    return `${Math.floor(days / 365)}y ago`;
}
