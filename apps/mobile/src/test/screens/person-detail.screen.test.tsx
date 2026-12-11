import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxRow } from '@/db';
import type { PersonRow } from '@/services/people-wire';
import { router, setParams } from '../expo-router-stub';
import PersonDetail from '../../../app/people/[uid]';

/**
 * `app/people/[uid].tsx` — one person in the CRM. Here: the header, the not-found
 * state, and the activity timeline that links back to their replies (web's
 * `PersonDetailPanel` links each of those rows into the inbox).
 */

const state = vi.hoisted(() => ({
    row: null as unknown,
    isLoading: false,
    activity: [] as unknown[],
    prompts: [] as unknown[],
}));

vi.mock('@/hooks/use-people', () => ({
    usePerson: () => ({ row: state.row, isLoading: state.isLoading }),
    usePeople: () => ({ rows: state.row ? [state.row] : [] }),
    usePersonNotes: () => ({ notes: { displayName: '', notes: '', tags: [], label: '' } }),
    usePersonActivity: () => state.activity,
    useSavePersonNotes: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
    useSavePersonDisplayName: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
    useSavePersonTags: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
    useMergePerson: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/use-prompts', () => ({ usePrompts: () => ({ data: state.prompts }) }));
// Form fields with their own save machinery; not what this file is about.
vi.mock('@/components/NotesField', () => ({ NotesField: () => null }));
vi.mock('@/components/DisplayNameField', () => ({ DisplayNameField: () => null }));
vi.mock('@/components/TagsField', () => ({ TagsField: () => null }));

function personRow(id: string): PersonRow {
    return {
        person: {
            profile: { id, displayName: 'Jane Q. Replier', handle: 'janereplies' },
            totalReplies: 3,
            firstReplyAt: '2026-01-01T00:00:00.000Z',
            lastReplyDate: '2026-01-02T00:00:00.000Z',
            aliasUids: [],
        },
        device: null,
    };
}

function reply(id: string, overrides: Partial<InboxRow> = {}): InboxRow {
    return {
        id,
        prompt_id: 'p1',
        caller_uid: 'u1',
        caller_label: 'Jane',
        audio_url: null,
        duration_ms: 5_000,
        transcript: 'Loved it',
        summary: null,
        sentiment: null,
        energy_level: null,
        engagement_score: null,
        is_unread: 0,
        status: 'live',
        notes: null,
        local_dirty: null,
        created_at: Date.now(),
        updated_at: Date.now(),
        ...overrides,
    };
}

beforeEach(() => {
    state.row = personRow('u1');
    state.isLoading = false;
    state.activity = [];
    state.prompts = [{ id: 'p1', title: 'The finale' }];
    setParams({ uid: 'u1' });
});

describe('person detail', () => {
    it('shows who the person is', () => {
        render(<PersonDetail />);
        expect(screen.getAllByText('Jane Q. Replier').length).toBeGreaterThan(0);
    });

    it('says "Person not found" and offers a way back for an unknown uid', () => {
        state.row = null;
        render(<PersonDetail />);
        expect(screen.getByText('Person not found')).toBeTruthy();
        fireEvent.click(screen.getByText('Back to relationships'));
        expect(router.back).toHaveBeenCalled();
    });

    it('lists their replies in the activity timeline, labelled with the prompt', () => {
        state.activity = [reply('r1'), reply('r2', { transcript: 'Second one' })];
        render(<PersonDetail />);
        expect(screen.getByText('Recent activity')).toBeTruthy();
        expect(screen.getAllByText('The finale')).toHaveLength(2);
        expect(screen.getByText('Second one')).toBeTruthy();
    });

    it('opens the reply when an activity row is tapped', () => {
        state.activity = [reply('r1')];
        render(<PersonDetail />);
        fireEvent.click(screen.getByTestId('person-activity-r1'));
        expect(router.push).toHaveBeenCalledWith('/replies/r1');
    });

    it('says nothing is cached on this device, rather than that nothing happened', () => {
        render(<PersonDetail />);
        expect(screen.getByText(/No voicemails from this person on this device yet/)).toBeTruthy();
    });
});
