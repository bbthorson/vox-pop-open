/**
 * Is `value` safe to navigate to after sign-in — a path on this origin?
 *
 * A pattern on the raw string is not enough. The URL parser strips tab, CR and
 * LF from anywhere in its input before parsing, so `/\t/evil.example` passes
 * "one slash, then a non-slash" and then navigates as `//evil.example`, a
 * protocol-relative URL on another host. Backslashes are folded into slashes
 * the same way.
 *
 * So the value is resolved the way the browser will resolve it, against the
 * current origin, and the result has to still be on that origin. Control
 * characters are refused outright rather than reasoned about.
 */
export function isSafeRedirectPath(value: string | null | undefined, origin: string): value is string {
  if (!value) return false;
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  // A same-origin *path* only: no scheme, no protocol-relative form.
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return false;
  try {
    return new URL(value, origin).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}
