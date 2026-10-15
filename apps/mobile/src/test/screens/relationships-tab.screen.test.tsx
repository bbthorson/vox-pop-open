import { fireEvent, render, screen } from '@testing-library/react';
import type { MergedPerson } from '@vox-pop/shared/types/people';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonRow } from '@/services/people-wire';
import { router } from '../expo-router-stub';
import RelationshipsScreen from '../../../app/(tabs)/relationships';

/**
 * Relationships tab — the audience as an opinionated CRM: who replied, how
 * often, when; named by you where you have named them; searchable and sortable.
 */

const state = vi.hoisted(() => ({
    rows: [] as unknown[],
    isLoading: false,
    isError: false,
}));

vi.mock('@/hooks/use-people', () => ({
    usePeople: () => ({
        rows: state.rows,
        isLoading: state.isLoading,
        isFetching: false,
        isError: state.isError,
        refetch: vi.fn(),
    }),
}));

function person(id: string, overrides: Partial<MergedPerson> = {}): PersonRow {
    return {
        person: {
            profile: { id, displayName: id },
            totalReplies: 2,
            firstReplyAt: '2026-01-01T00:00:00.000Z',
            lastReplyDate: '2026-01-02T00:00:00.000Z',
            aliasUids: [],
            ...overrides,
        },
        device: null,
    };
}

/** The order the rows appear in, by their test ids. */
const order = () =>
    screen.getAllByTestId(/^person-row-/).map((el) => el.getAttribute('data-testid'));

beforeEach(() => {
    state.rows = [];
    state.isLoading = false;
    state.isError = false;
});

describe('relationships tab', () => {
    it('lists people with their reply counts', () => {
        state.rows = [person('ada'), person('grace', { totalReplies: 1 })];
        render(<RelationshipsScreen />);
        expect(screen.getByText('ada')).toBeTruthy();
        expect(screen.getByText('2 replies')).toBeTruthy();
        expect(screen.getByText('1 reply')).toBeTruthy();
    });

    it('prefers the name the viewer gave someone over the account name', () => {
        state.rows = [person('u1', { viewerDisplayName: 'Mum' })];
        render(<RelationshipsScreen />);
        expect(screen.getByText('Mum')).toBeTruthy();
        expect(screen.queryByText('u1')).toBeNull();
    });

    it('opens the person detail by uid', () => {
        state.rows = [person('u1')];
        render(<RelationshipsScreen />);
        fireEvent.click(screen.getByTestId('person-row-u1'));
        expect(router.push).toHaveBeenCalledWith('/people/u1');
    });

    it('sorts by most recent reply by default', () => {
        state.rows = [
            person('older', { lastReplyDate: '2026-01-01T00:00:00.000Z' }),
            person('newer', { lastReplyDate: '2026-03-01T00:00:00.000Z' }),
        ];
        render(<RelationshipsScreen />);
        expect(order()).toEqual(['person-row-newer', 'person-row-older']);
    });

    it('re-sorts when another order is picked', () => {
        state.rows = [
            person('few', { totalReplies: 1, lastReplyDate: '2026-03-01T00:00:00.000Z' }),
            person('many', { totalReplies: 9, lastReplyDate: '2026-01-01T00:00:00.000Z' }),
        ];
        render(<RelationshipsScreen />);
        fireEvent.click(screen.getByTestId('people-sort-select'));
        fireEvent.click(screen.getByText('Most Active'));
        expect(order()).toEqual(['person-row-many', 'person-row-few']);
    });

    it('filters by name as the viewer types in search', () => {
        state.rows = [person('ada'), person('grace')];
        render(<RelationshipsScreen />);
        fireEvent.click(screen.getByTestId('panel-search-open'));
        fireEvent.change(screen.getByLabelText('Search Relationships'), { target: { value: 'gra' } });
        expect(order()).toEqual(['person-row-grace']);
    });

    it('says "No matches" when a search finds nobody', () => {
        state.rows = [person('ada')];
        render(<RelationshipsScreen />);
        fireEvent.click(screen.getByTestId('panel-search-open'));
        fireEvent.change(screen.getByLabelText('Search Relationships'), { target: { value: 'zzz' } });
        expect(screen.getByText('No matches')).toBeTruthy();
    });

    it('opens the address book, a separate surface from the CRM', () => {
        render(<RelationshipsScreen />);
        fireEvent.click(screen.getByTestId('open-address-book'));
        expect(router.push).toHaveBeenCalledWith('/contacts');
    });

    it('explains an empty roster', () => {
        render(<RelationshipsScreen />);
        expect(screen.getByText('Your people live here')).toBeTruthy();
    });

    it('points at the address book when the list cannot load', () => {
        state.isError = true;
        render(<RelationshipsScreen />);
        expect(screen.getByText("Couldn't load your relationships")).toBeTruthy();
        expect(screen.getByText(/address book is still available/i)).toBeTruthy();
    });

    it('keeps the last list on screen and says so when a refresh fails', () => {
        state.rows = [person('ada')];
        state.isError = true;
        render(<RelationshipsScreen />);
        expect(screen.getByText('ada')).toBeTruthy();
        expect(screen.getByText(/Showing the last list loaded/)).toBeTruthy();
    });
});
