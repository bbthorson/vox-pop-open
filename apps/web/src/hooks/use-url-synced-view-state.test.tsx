import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { useUrlSyncedViewState } from './use-url-synced-view-state';

/**
 * The hook that gave Prompts and Relationships the durable arrangement the
 * Inbox already had. What matters is the URL contract: defaults stay off it,
 * non-defaults go on it, `replaceState` (not push), and popstate reads it back.
 */

type View = { sort: string; query: string };

const DEFAULTS: View = { sort: 'recent', query: '' };

function Harness({ initial = DEFAULTS }: { initial?: View }) {
    const [view, setView] = useUrlSyncedViewState<View>({
        params: { sort: 'testSort', query: 'testQ' },
        initial,
        defaults: DEFAULTS,
        parse: (sp) => ({ sort: sp.get('testSort') ?? 'recent', query: sp.get('testQ') ?? '' }),
    });
    return (
        <div>
            <output data-testid="sort">{view.sort}</output>
            <output data-testid="query">{view.query}</output>
            <button onClick={() => setView({ sort: 'name' })}>set sort</button>
            <button onClick={() => setView({ query: 'abc' })}>set query</button>
            <button onClick={() => setView({ sort: 'recent' })}>reset sort</button>
        </div>
    );
}

function search() {
    return new URLSearchParams(window.location.search);
}

describe('useUrlSyncedViewState', () => {
    beforeEach(() => {
        window.history.replaceState(null, '', '/?tab=prompts');
    });

    it('starts from the server-passed values without writing the URL', () => {
        render(<Harness initial={{ sort: 'name', query: 'hi' }} />);

        expect(screen.getByTestId('sort').textContent).toBe('name');
        // Nothing mirrored yet — the caller already got these FROM the URL, and
        // writing on mount would be a redundant history entry on every load.
        expect(search().get('testSort')).toBeNull();
    });

    it('mirrors a non-default value to its param', () => {
        render(<Harness />);
        fireEvent.click(screen.getByText('set sort'));

        expect(screen.getByTestId('sort').textContent).toBe('name');
        expect(search().get('testSort')).toBe('name');
    });

    it('omits a value equal to its default instead of writing it', () => {
        render(<Harness />);
        fireEvent.click(screen.getByText('set sort'));
        expect(search().get('testSort')).toBe('name');

        fireEvent.click(screen.getByText('reset sort'));

        // `?testSort=recent` and no param at all must not be two ways of saying
        // the same thing.
        expect(search().get('testSort')).toBeNull();
    });

    it('preserves params it does not own', () => {
        render(<Harness />);
        fireEvent.click(screen.getByText('set sort'));

        expect(search().get('tab')).toBe('prompts');
    });

    it('updates one field without clearing the others', () => {
        render(<Harness />);
        fireEvent.click(screen.getByText('set sort'));
        fireEvent.click(screen.getByText('set query'));

        expect(search().get('testSort')).toBe('name');
        expect(search().get('testQ')).toBe('abc');
    });

    it('replaces rather than pushes, so Back is not a slow backspace', () => {
        const before = window.history.length;
        render(<Harness />);
        fireEvent.click(screen.getByText('set sort'));
        fireEvent.click(screen.getByText('set query'));

        expect(window.history.length).toBe(before);
    });

    it('re-reads every param on popstate', () => {
        render(<Harness />);

        act(() => {
            window.history.replaceState(null, '', '/?tab=prompts&testSort=name&testQ=zz');
            window.dispatchEvent(new PopStateEvent('popstate'));
        });

        expect(screen.getByTestId('sort').textContent).toBe('name');
        expect(screen.getByTestId('query').textContent).toBe('zz');
    });
});
