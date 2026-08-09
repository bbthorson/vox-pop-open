/**
 * Shared phone-number formatting helpers for the phone-OTP login surfaces
 * (`LoginWidget`, `AuthGate`) and the `<PhoneInput>` component. Extracted from
 * the two identical copies that previously lived inline in those components
 * (see docs/tech-debt.md → "Login phone-OTP flow duplicated").
 */

/**
 * Format a stored E.164 number for display: `+15558675309` → `(555) 867-5309`.
 *
 * US (`+1`) formatting only; non-US or unparseable input passes through
 * unchanged. Null-safe — returns `''` for null/undefined (the AuthGate
 * variant's behavior, a strict superset of LoginWidget's non-null contract).
 */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  if (!phone.startsWith('+1')) return phone;
  const digits = phone.replace(/\D/g, '');
  const local = digits.length > 10 ? digits.slice(-10) : digits;
  if (local.length !== 10) return phone;
  return `(${local.slice(0, 3)}) ${local.slice(3, 6)}-${local.slice(6)}`;
}

/**
 * Format raw local digits as the user types — US (`+1`) formatting only.
 * Other countries get the digits back untouched.
 */
export function formatPhoneDisplay(digits: string, countryCode: string): string {
  if (countryCode !== '+1') return digits;
  if (digits.length === 0) return '';
  if (digits.length <= 3) return `(${digits}`;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

/**
 * Raw user input → E.164, US-only: `(555) 867-5309` → `+15558675309`.
 *
 * The inverse of {@link formatPhoneDisplay}, and the conversion every caller
 * has to do before handing a typed number to an API. It was written inline
 * twice inside apps/web's `CallForwardingSetup` alone, and apps/mobile's call
 * routing screen needs the identical rule — including the `1`-prefix case,
 * which is the part people get wrong (`5551234567` and `15551234567` must
 * produce the same number, not `+15551234567` and `+115551234567`).
 *
 * Returns `null` when the input can't be a US number, so callers branch on a
 * value rather than re-deriving "is this long enough" at each site.
 */
export function toE164US(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}
