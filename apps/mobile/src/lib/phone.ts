/**
 * Phone-number normalisation for the address book and the screening allowlist.
 *
 * **Pure** — no `react-native`, no `op-sqlite` — so the vitest suite covers it.
 *
 * Everything the BFF accepts as a screening number is E.164
 * (`ScreeningRuleInputSchema`: `/^\+[1-9]\d{6,14}$/`), and telephony matches
 * callers against that exact string. A number saved in any other shape would
 * never match the call it was meant for, so every path that writes a number
 * funnels through {@link toE164}.
 *
 * This is deliberately not libphonenumber. It handles what an address book
 * actually contains — `+`-prefixed numbers, `00` international prefixes, and
 * national numbers in the user's home calling code — and returns `null` for
 * anything it cannot place with confidence. Refusing is the safe answer: a
 * guessed country code files a real contact under a stranger's number.
 */

/** The shape `ScreeningRuleInputSchema` enforces. Keep in step with `api-codecs.ts`. */
const E164 = /^\+[1-9]\d{6,14}$/;

/** True when `value` is already a well-formed E.164 number. */
export function isE164(value: string): boolean {
    return E164.test(value);
}

/**
 * Best-effort E.164 for a raw phone string, or `null` when it cannot be placed.
 *
 * @param raw           As typed or as stored in the OS contact card.
 * @param defaultCallingCode  Country calling code, digits only, applied to
 *   numbers written in national form. `'1'` (NANP) by default; pass the
 *   device's own code to import a non-US address book.
 */
export function toE164(raw: string, defaultCallingCode = '1'): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;

    // Extensions ("555-1234 ext. 9", "x9", ";ext=9") are not part of the line
    // a caller dials, and would otherwise be read as extra digits.
    const withoutExt = trimmed.replace(/\s*(?:;ext=|ext\.?|extension|x|#)\s*\d+\s*$/i, '');

    const hasPlus = withoutExt.startsWith('+');
    const digits = withoutExt.replace(/\D/g, '');
    if (!digits) return null;

    let candidate: string;
    if (hasPlus) {
        candidate = `+${digits}`;
    } else if (digits.startsWith('00')) {
        // "00" is the international call prefix across most of the world.
        candidate = `+${digits.slice(2)}`;
    } else if (defaultCallingCode === '1') {
        // NANP: ten national digits, or eleven with the trunk "1" written out.
        if (digits.length === 10) candidate = `+1${digits}`;
        else if (digits.length === 11 && digits.startsWith('1')) candidate = `+${digits}`;
        else return null;
    } else {
        // Other regions: drop one leading trunk "0", then prepend the code.
        const national = digits.startsWith('0') ? digits.slice(1) : digits;
        candidate = `+${defaultCallingCode}${national}`;
    }

    return isE164(candidate) ? candidate : null;
}
