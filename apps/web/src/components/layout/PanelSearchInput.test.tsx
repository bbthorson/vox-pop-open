import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { PanelSearchInput } from './PanelSearchInput';

describe('PanelSearchInput', () => {
    it('reports typing to the parent when enabled', async () => {
        const onChange = vi.fn();
        render(<PanelSearchInput value="" onChange={onChange} ariaLabel="Search replies" />);

        await userEvent.type(screen.getByLabelText('Search replies'), 'a');

        expect(onChange).toHaveBeenCalledWith('a');
    });

    it('falls back to the placeholder for the accessible name', () => {
        render(<PanelSearchInput value="" onChange={vi.fn()} placeholder="Search replies…" />);
        expect(screen.getByLabelText('Search replies…')).toBeDefined();
    });

    // The disabled path exists for a search backend that cannot return results
    // yet (reply search has no transcript source — docs/tech-debt.md #12). The
    // point is that the reason REACHES the user, so assert on the accessible
    // name and not just the `disabled` attribute.
    describe('when disabled with a reason', () => {
        const reason = 'Search needs transcripts — coming soon';

        it('is inert and cannot be typed into', async () => {
            const onChange = vi.fn();
            render(
                <PanelSearchInput
                    value=""
                    onChange={onChange}
                    ariaLabel="Search replies"
                    disabled
                    disabledReason={reason}
                />
            );

            const input = screen.getByLabelText(reason) as HTMLInputElement;
            expect(input.disabled).toBe(true);

            await userEvent.type(input, 'podcast');
            expect(onChange).not.toHaveBeenCalled();
        });

        it('surfaces the reason as the label, placeholder, and hover title', () => {
            render(
                <PanelSearchInput
                    value=""
                    onChange={vi.fn()}
                    placeholder="Search replies…"
                    ariaLabel="Search replies"
                    disabled
                    disabledReason={reason}
                />
            );

            // The reason REPLACES the generic label/placeholder — a user who
            // can't type needs the explanation where the prompt used to be.
            const input = screen.getByLabelText(reason);
            expect(input.getAttribute('placeholder')).toBe(reason);
            expect(input.getAttribute('title')).toBe(reason);
            expect(screen.queryByLabelText('Search replies')).toBeNull();
        });

        it('keeps the normal label when no reason is supplied', () => {
            render(
                <PanelSearchInput value="" onChange={vi.fn()} ariaLabel="Search replies" disabled />
            );

            const input = screen.getByLabelText('Search replies') as HTMLInputElement;
            expect(input.disabled).toBe(true);
            expect(input.getAttribute('title')).toBeNull();
        });
    });
});
