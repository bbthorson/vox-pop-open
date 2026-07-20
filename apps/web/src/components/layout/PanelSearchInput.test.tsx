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

    it('prefers the aria-label over the placeholder for the accessible name', () => {
        render(
            <PanelSearchInput
                value=""
                onChange={vi.fn()}
                placeholder="Search replies…"
                ariaLabel="Search replies"
            />
        );
        expect(screen.getByLabelText('Search replies')).toBeDefined();
    });
});
