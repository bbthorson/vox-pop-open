/**
 * Extract display initials from a handle or name string.
 * Used consistently across avatar components.
 *
 * @param value - Handle, name, phone number, or fallback
 * @param length - Number of characters (default 2)
 * @returns Uppercase initials string
 */
export function getInitials(value: string | null | undefined, length: number = 2): string {
    const str = value || 'U';
    return str.slice(0, length).toUpperCase();
}
