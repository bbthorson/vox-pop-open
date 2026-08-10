import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import React, { useState } from 'react';
import { PanelSearch } from './PanelSearch';
import { PanelHeader } from './PanelHeader';

/**
 * Mirrors how a list panel wires this up: the panel owns both the query and the
 * open flag, and drops the title and the trailing control while search is open.
 * The point of the harness is that the "is it gone" assertions below are about
 * the real composition, not about PanelSearch in isolation.
 */
function Harness({ onChange = vi.fn() }: { onChange?: (v: string) => void }) {
    const [open, setOpen] = useState(false);
    const [value, setValue] = useState('');

    return (
        <PanelHeader
            title={open ? undefined : 'Inbox'}
            left={
                <PanelSearch
                    open={open}
                    onOpenChange={setOpen}
                    value={value}
                    onChange={(v) => {
                        setValue(v);
                        onChange(v);
                    }}
                    label="Search Inbox"
                />
            }
            right={open ? undefined : <button type="button">View</button>}
        />
    );
}

describe('PanelSearch', () => {
    it('starts collapsed, naming the scope it will search', () => {
        render(<Harness />);

        expect(screen.getByLabelText('Search Inbox')).toBeDefined();
        expect(screen.getByText('Inbox')).toBeDefined();
    });

    it('opens into a field and takes the title and trailing control off the bar', async () => {
        render(<Harness />);

        await userEvent.click(screen.getByTestId('panel-search-open'));

        // The field, focused, so typing lands without a second tap.
        const field = screen.getByLabelText('Search Inbox');
        expect(field.tagName).toBe('INPUT');
        expect(document.activeElement).toBe(field);

        // Genuinely unmounted rather than visually covered — an overlay would
        // leave both of these in the a11y tree and the tab order.
        expect(screen.queryByText('Inbox')).toBeNull();
        expect(screen.queryByText('View')).toBeNull();
    });

    it('clears the query when dismissed, so no invisible filter is left behind', async () => {
        const onChange = vi.fn();
        render(<Harness onChange={onChange} />);

        await userEvent.click(screen.getByTestId('panel-search-open'));
        await userEvent.type(screen.getByLabelText('Search Inbox'), 'beep');
        expect(onChange).toHaveBeenLastCalledWith('beep');

        await userEvent.click(screen.getByTestId('panel-search-close'));

        expect(onChange).toHaveBeenLastCalledWith('');
        expect(screen.getByText('Inbox')).toBeDefined();
        expect(screen.getByText('View')).toBeDefined();
    });

    it('dismisses on Escape', async () => {
        const onChange = vi.fn();
        render(<Harness onChange={onChange} />);

        await userEvent.click(screen.getByTestId('panel-search-open'));
        await userEvent.type(screen.getByLabelText('Search Inbox'), 'beep{Escape}');

        expect(onChange).toHaveBeenLastCalledWith('');
        expect(screen.getByTestId('panel-search-open')).toBeDefined();
    });
});
