'use client';

import React from 'react';
import { Input } from '@vox-pop/ui/components/ui/input';
import CountryCodeSelect, { type CountryCode, getMaxDigits } from '@vox-pop/ui/components/ui/CountryCodeSelect';
import { formatPhoneDisplay } from '@vox-pop/web-auth/lib/phone-format';

interface PhoneInputProps {
  /** Selected country code (e.g. `+1`). */
  countryCode: CountryCode;
  /** Called when the user picks a different country code. */
  onCountryChange: (code: CountryCode) => void;
  /** Raw local digits (no country code, no formatting). */
  digits: string;
  /** Receives already-stripped, max-clamped digits. */
  onDigitsChange: (digits: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Passthrough class for the `<input>` element. */
  inputClassName?: string;
  /** Wrapper class (appended to the base `flex items-center gap-2`). */
  className?: string;
  /**
   * `default` renders the shared `<Input>` (the dashboard look — used by
   * `LoginWidget`). `plain` renders a raw `<input>` so callers like
   * `AuthGate`'s bottom sheet can supply their own `ink-*`/`surface-*` theme
   * via `inputClassName` without inheriting the dashboard control style.
   */
  variant?: 'default' | 'plain';
}

/**
 * `<PhoneInput>` — the country selector + phone field shared by the two
 * phone-OTP surfaces. Owns the display formatting, digit stripping, max-digit
 * clamping, placeholder and a11y attributes that were previously duplicated in
 * `LoginWidget` and `AuthGate`. Purely presentational: the caller owns the
 * `countryCode`/`digits` state (typically via `usePhoneOtpFlow`).
 */
export function PhoneInput({
  countryCode,
  onCountryChange,
  digits,
  onDigitsChange,
  disabled = false,
  autoFocus = false,
  inputClassName,
  className,
  variant = 'default',
}: PhoneInputProps) {
  const placeholder = countryCode === '+1' ? '(555) 867-5309' : 'Phone number';
  const value = formatPhoneDisplay(digits, countryCode);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.replace(/\D/g, '').slice(0, getMaxDigits(countryCode));
    onDigitsChange(raw);
  };

  const shared = {
    type: 'tel' as const,
    'aria-label': 'Phone number',
    placeholder,
    value,
    onChange: handleChange,
    disabled,
    autoComplete: 'tel-national',
    inputMode: 'numeric' as const,
    autoFocus,
  };

  return (
    <div className={`flex items-center gap-2 ${className ?? ''}`}>
      <CountryCodeSelect value={countryCode} onChange={onCountryChange} disabled={disabled} />
      {variant === 'default' ? (
        <Input {...shared} className={inputClassName} />
      ) : (
        <input {...shared} className={inputClassName} />
      )}
    </div>
  );
}
