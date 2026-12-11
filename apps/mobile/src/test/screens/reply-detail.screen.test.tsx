import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxRow } from '@/db';
import { router, setParams } from '../expo-router-stub';
import ReplyDetail from '../../../app/replies/[id]';

/**
 * `app/replies/[id].tsx` — the join between Prompts and Relationships. These
 * tests cover that join (the prompt it answers and the person who sent it, each
 * a link out) and the AI-score chips, both mirroring web's `ReplyDetailPanel`.
 */

const state = vi.hoisted(() => ({
    reply: null as unknown,
    prompts: [] as unknown[],
    person: null as unknown,
}));

const noop = { mutate: vi.fn(), isPending: false };
vi.mock('@/hooks/use-inbox', () => ({
    useReply: () => ({ data: state.reply }),
    useReplyAudioUrl: () => ({ data: null }),
    useAdjacentReplies: () => ({ prevId: null, nextId: null }),
    useMarkRead: () => noop,
    useMarkUnread: () => noop,
    useReplyStatus: () => noop,
    useSaveReplyNotes: () => vi.fn(),
}));
vi.mock('@/hooks/use-prompts', () => ({ usePrompts: () => ({ data: state.prompts }) }));
vi.mock('@/hooks/use-people', () => ({ usePerson: () => ({ row: state.person }) }));
vi.mock('@/hooks/use-reply-download', () => ({ useReplyDownload: () => ({ download: vi.fn() }) }));
// Out of scope here, and each pulls in native modules of its own.
vi.mock('@/components/PushPrimer', () => ({ PushPrimer: () => null }));
vi.mock('@/components/ReplyActionSheet', () => ({ ReplyActionSheet: () => null }));
vi.mock('@/components/NotesField', () => ({ NotesField: () => null }));

function reply(overrides: Partial<InboxRow> = {}): InboxRow {
    return {
        id: 'r1',
        prompt_id: 'p1',
        caller_uid: 'u1',
        caller_label: 'Ada',
        audio_url: null,
        duration_ms: 12_000,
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
    state.reply = reply();
    state.prompts = [{ id: 'p1', title: 'The finale' }];
    state.person = { person: { profile: { id: 'u1' } } };
    setParams({ id: 'r1' });
});

describe('reply detail links', () => {
    it('links the prompt line to the prompt detail', () => {
        render(<ReplyDetail />);
        fireEvent.click(screen.getByTestId('reply-detail-prompt-link'));
        expect(router.push).toHaveBeenCalledWith('/prompts/p1');
    });

    it('links the sender to their person page when they are in the rollup', () => {
        render(<ReplyDetail />);
        fireEvent.click(screen.getByTestId('reply-detail-sender-link'));
        expect(router.push).toHaveBeenCalledWith('/people/u1');
    });

    it('offers no sender link for a caller who is not in the rollup', () => {
        state.person = null;
        render(<ReplyDetail />);
        expect(screen.queryByTestId('reply-detail-sender-link')).toBeNull();
    });

    it('offers no prompt link when the prompt is not in the list', () => {
        state.prompts = [];
        render(<ReplyDetail />);
        expect(screen.queryByTestId('reply-detail-prompt-link')).toBeNull();
    });
});

describe('reply detail insights', () => {
    it('shows sentiment, energy and engagement chips with web\'s labels', () => {
        state.reply = reply({ sentiment: 'Positive', energy_level: 'High', engagement_score: 7 });
        render(<ReplyDetail />);
        expect(screen.getByTestId('reply-insights')).toBeTruthy();
        expect(screen.getByText('Positive')).toBeTruthy();
        expect(screen.getByText('High Energy')).toBeTruthy();
        expect(screen.getByText('Engagement: 7/10')).toBeTruthy();
    });

    it('shows only the scores that exist', () => {
        state.reply = reply({ engagement_score: 4 });
        render(<ReplyDetail />);
        expect(screen.getByText('Engagement: 4/10')).toBeTruthy();
        expect(screen.queryByText(/Energy/)).toBeNull();
    });

    it('leaves the section out for a reply that has not been scored', () => {
        render(<ReplyDetail />);
        expect(screen.queryByTestId('reply-insights')).toBeNull();
    });
});
