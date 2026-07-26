import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OtpInput } from './OtpInput';

/**
 * Regression tests for the July 2026 UI/UX audit's OTP findings (H3–H5). This
 * is the last step between a captured recording and a submitted reply, and all
 * three defects were invisible to the type checker:
 *
 *  - H3: no resend affordance at all, so an undelivered SMS was a dead end.
 *  - H4: `autoComplete="one-time-code"` missing → no iOS/Android SMS autofill.
 *  - H5: `h-13` isn't on Tailwind's spacing scale (it jumps 12 → 14) and the
 *        preset extends no `spacing` key, so the class compiled to nothing and
 *        the boxes collapsed to line-height.
 */

function digitInputs(): HTMLInputElement[] {
    return screen.getAllByRole('textbox') as HTMLInputElement[];
}

describe('OtpInput', () => {
    it('marks every digit box for one-time-code autofill', () => {
        render(<OtpInput onComplete={vi.fn()} />);
        const inputs = digitInputs();
        expect(inputs).toHaveLength(6);
        for (const input of inputs) {
            expect(input).toHaveAttribute('autocomplete', 'one-time-code');
            expect(input).toHaveAttribute('inputmode', 'numeric');
        }
    });

    it('sizes the boxes with a real Tailwind height class', () => {
        render(<OtpInput onComplete={vi.fn()} />);
        for (const input of digitInputs()) {
            // The specific tier matters less than it being ON the scale —
            // `h-13` silently produced no height at all.
            expect(input.className).toMatch(/\bh-(12|14|16)\b/);
            expect(input.className).not.toMatch(/\bh-13\b/);
        }
    });

    it('groups the six boxes under one accessible name', () => {
        render(<OtpInput onComplete={vi.fn()} />);
        expect(screen.getByRole('group', { name: /verification code/i })).toBeInTheDocument();
    });

    it('offers a resend when a handler is provided, and calls it', async () => {
        const onResend = vi.fn();
        render(<OtpInput onComplete={vi.fn()} onResend={onResend} />);

        const button = screen.getByRole('button', { name: /^resend code$/i });
        expect(button).toBeEnabled();

        await userEvent.click(button);
        expect(onResend).toHaveBeenCalledOnce();
    });

    it('disables the resend during cooldown and counts down in the label', () => {
        render(<OtpInput onComplete={vi.fn()} onResend={vi.fn()} resendCooldown={27} />);

        const button = screen.getByRole('button', { name: /resend code in 27s/i });
        expect(button).toBeDisabled();
    });

    it('hides the resend entirely when no handler is wired', () => {
        // The pre-fix state: the affordance must not appear as dead chrome if
        // the caller hasn't supplied a resend.
        render(<OtpInput onComplete={vi.fn()} />);
        expect(screen.queryByRole('button', { name: /resend/i })).toBeNull();
    });

    it('hides both recovery actions while verifying so they cannot race the confirm', () => {
        render(
            <OtpInput
                onComplete={vi.fn()}
                onResend={vi.fn()}
                onBack={vi.fn()}
                isVerifying
            />,
        );
        expect(screen.queryByRole('button', { name: /resend/i })).toBeNull();
        expect(screen.queryByRole('button', { name: /different number/i })).toBeNull();
    });

    it('auto-submits once every box is filled, even when an earlier digit is corrected last', async () => {
        // Guards the existing fix this component documents: keying submission
        // off the LAST index stranded users who fixed an earlier digit last.
        const onComplete = vi.fn();
        render(<OtpInput onComplete={onComplete} />);
        const inputs = digitInputs();

        for (let i = 0; i < 6; i++) {
            await userEvent.type(inputs[i], String(i + 1));
        }
        expect(onComplete).toHaveBeenCalledWith('123456');

        onComplete.mockClear();
        // Correct box 0. Each box is `maxLength={1}`, so a real correction is
        // clear-then-retype — the browser drops keystrokes into a full box.
        // Once the code is complete again it must resubmit, even though the
        // final digit landed in box 0 rather than box 5.
        await userEvent.clear(inputs[0]);
        expect(onComplete).not.toHaveBeenCalled();

        await userEvent.type(inputs[0], '9');
        expect(onComplete).toHaveBeenCalledWith('923456');
    });
});
