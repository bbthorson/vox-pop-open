import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { PhoneInput } from './PhoneInput';

describe('PhoneInput', () => {
    beforeEach(() => vi.clearAllMocks());

    it('renders the formatted US display for the current digits', () => {
        render(
            <PhoneInput
                countryCode="+1"
                onCountryChange={vi.fn()}
                digits="5558675309"
                onDigitsChange={vi.fn()}
            />,
        );
        expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('(555) 867-5309');
    });

    it('strips non-digits and clamps to the country max on input', () => {
        const onDigitsChange = vi.fn();
        render(
            <PhoneInput
                countryCode="+1"
                onCountryChange={vi.fn()}
                digits=""
                onDigitsChange={onDigitsChange}
            />,
        );
        fireEvent.change(screen.getByRole('textbox'), { target: { value: '(555) 867-5309 1234' } });
        // US max is 10 digits — extra trailing digits are clamped off.
        expect(onDigitsChange).toHaveBeenCalledWith('5558675309');
    });

    it('fires onCountryChange when the selector changes', () => {
        const onCountryChange = vi.fn();
        render(
            <PhoneInput
                countryCode="+1"
                onCountryChange={onCountryChange}
                digits=""
                onDigitsChange={vi.fn()}
            />,
        );
        fireEvent.change(screen.getByRole('combobox'), { target: { value: '+44' } });
        expect(onCountryChange).toHaveBeenCalledWith('+44');
    });

    it('plain variant renders a raw input carrying the passthrough class', () => {
        render(
            <PhoneInput
                variant="plain"
                countryCode="+1"
                onCountryChange={vi.fn()}
                digits=""
                onDigitsChange={vi.fn()}
                inputClassName="ink-test-class"
            />,
        );
        expect(screen.getByRole('textbox').className).toContain('ink-test-class');
    });
});
