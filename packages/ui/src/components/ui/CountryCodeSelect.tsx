'use client';

import React from 'react';

/**
 * Supported country codes for phone number input.
 * maxDigits is the expected number of local digits (excluding country code).
 */
const COUNTRY_CODES = [
    { code: '+1', label: 'US', flag: '🇺🇸', maxDigits: 10 },
    { code: '+44', label: 'UK', flag: '🇬🇧', maxDigits: 10 },
    { code: '+61', label: 'AU', flag: '🇦🇺', maxDigits: 9 },
    { code: '+91', label: 'IN', flag: '🇮🇳', maxDigits: 10 },
    { code: '+49', label: 'DE', flag: '🇩🇪', maxDigits: 11 },
    { code: '+33', label: 'FR', flag: '🇫🇷', maxDigits: 9 },
    { code: '+81', label: 'JP', flag: '🇯🇵', maxDigits: 10 },
    { code: '+55', label: 'BR', flag: '🇧🇷', maxDigits: 11 },
    { code: '+52', label: 'MX', flag: '🇲🇽', maxDigits: 10 },
    { code: '+82', label: 'KR', flag: '🇰🇷', maxDigits: 10 },
] as const;

export type CountryCode = typeof COUNTRY_CODES[number]['code'];

interface CountryCodeSelectProps {
    /** Current selected country code value (e.g. '+1') */
    value: CountryCode;
    /** Called when the user selects a different country code */
    onChange: (code: CountryCode) => void;
    /** Whether the selector is disabled */
    disabled?: boolean;
    /** Additional CSS classes */
    className?: string;
}

/**
 * A country-code selector for phone number inputs.
 */
export default function CountryCodeSelect({
    value,
    onChange,
    disabled = false,
    className = '',
}: CountryCodeSelectProps) {
    return (
        <select
            value={value}
            onChange={(e) => onChange(e.target.value as CountryCode)}
            disabled={disabled}
            className={`inline-flex items-center text-sm border border-input bg-background rounded-md px-2 py-1 ${className}`}
            aria-label="Country code"
        >
            {COUNTRY_CODES.map((country) => (
                <option key={country.code} value={country.code}>
                    {country.flag} {country.code} ({country.label})
                </option>
            ))}
        </select>
    );
}

/** Get the expected local digit count for a country code. Defaults to 10 if unknown. */
export function getMaxDigits(code: string): number {
    const entry = COUNTRY_CODES.find((c) => c.code === code);
    return entry?.maxDigits ?? 10;
}

export { COUNTRY_CODES };
