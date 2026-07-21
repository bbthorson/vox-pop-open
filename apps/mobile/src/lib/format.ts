/**
 * Format a duration in milliseconds as MM:SS.
 */
export function formatDuration(ms: number): string {
    if (!Number.isFinite(ms) || ms < 0) return '0:00';
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

/**
 * Sanitize a handle string: lowercase, strip non-alphanumeric/underscore chars.
 */
export function sanitizeHandle(input: string): string {
    return input.toLowerCase().replace(/[^a-z0-9_]/g, '');
}
