import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PromptItem } from '@/services/prompt-wire';
import { router, setParams } from '../expo-router-stub';
import PromptsScreen from '../../../app/(tabs)/prompts';

/**
 * Prompts tab — your prompts, with the one callers currently hear on top. A row
 * opens that prompt's performance screen; archive and share work from the row.
 */

const state = vi.hoisted(() => ({
    prompts: [] as unknown[],
    isLoading: false,
    isError: false,
    routing: null as unknown,
    handle: 'brendan' as string | null,
    profileLoaded: true,
    setStatus: vi.fn(),
    setDefault: vi.fn(),
}));

vi.mock('@/hooks/use-prompts', () => ({
    usePrompts: () => ({
        data: state.prompts,
        isLoading: state.isLoading,
        isFetching: false,
        isError: state.isError,
        refetch: vi.fn(),
    }),
    useSetPromptStatus: () => ({ mutate: state.setStatus, isPending: false }),
}));
vi.mock('@/hooks/use-call-routing', () => ({
    useVoicemailRouting: () => ({ data: state.routing }),
    useSetDefaultVoicemailPrompt: () => ({ mutate: state.setDefault, isError: false, error: null }),
}));
vi.mock('@/hooks/use-profile', () => ({
    useProfile: () => ({
        data: state.handle ? { handle: state.handle } : null,
        isSuccess: state.profileLoaded,
    }),
}));
vi.mock('@/components/SharePromptSheet', () => ({
    SharePromptSheet: ({ target }: { target: { promptId: string } | null }) =>
        target ? <div data-testid="share-sheet">{target.promptId}</div> : null,
}));

function prompt(overrides: Partial<PromptItem> = {}): PromptItem {
    return {
        id: 'p1',
        uri: 'at://did:plc:me/dev.antiphony.audio.post/p1',
        title: 'What did you think of the finale?',
        audioUrl: null,
        durationMs: null,
        replyCount: 3,
        status: 'live',
        createdAt: 1,
        lastReplyAt: null,
        transcriptStatus: null,
        ...overrides,
    };
}

beforeEach(() => {
    state.prompts = [];
    state.isLoading = false;
    state.isError = false;
    state.routing = null;
    state.handle = 'brendan';
    state.profileLoaded = true;
    state.setStatus.mockClear();
    state.setDefault.mockClear();
    setParams({});
});

describe('prompts tab', () => {
    it('lists prompts with their reply counts', () => {
        state.prompts = [prompt(), prompt({ id: 'p2', title: 'Second', replyCount: 1 })];
        render(<PromptsScreen />);
        // Scoped to the rows: the greeting card above repeats its prompt's count.
        expect(within(screen.getByTestId('prompt-row-p1')).getByText('3 replies')).toBeTruthy();
        expect(within(screen.getByTestId('prompt-row-p2')).getByText('1 reply')).toBeTruthy();
    });

    it('opens the prompt performance screen when a row is tapped', () => {
        state.prompts = [prompt()];
        render(<PromptsScreen />);
        fireEvent.click(screen.getByTestId('prompt-row-p1'));
        expect(router.push).toHaveBeenCalledWith('/prompts/p1');
    });

    it('archives a live prompt from its row, and restores an archived one', () => {
        state.prompts = [prompt(), prompt({ id: 'p2', title: 'Old', status: 'archived' })];
        render(<PromptsScreen />);
        fireEvent.click(screen.getByText('Archive'));
        expect(state.setStatus).toHaveBeenCalledWith({ promptId: 'p1', status: 'archived' });
        fireEvent.click(screen.getByText('Restore'));
        expect(state.setStatus).toHaveBeenCalledWith({ promptId: 'p2', status: 'live' });
    });

    it('tapping archive does not also open the row', () => {
        state.prompts = [prompt()];
        render(<PromptsScreen />);
        fireEvent.click(screen.getByText('Archive'));
        expect(router.push).not.toHaveBeenCalled();
    });

    it('leads with the prompt callers hear: the pinned one, else the newest live', () => {
        state.prompts = [
            prompt({ id: 'new', title: 'Newest', createdAt: 20 }),
            prompt({ id: 'pin', title: 'Pinned one', createdAt: 10 }),
        ];
        const { unmount } = render(<PromptsScreen />);
        expect(screen.getByText('Callers currently hear')).toBeTruthy();
        expect(screen.getByText(/Following your most recent prompt/)).toBeTruthy();
        unmount();

        state.routing = { defaultPromptId: 'pin', extensions: {} };
        render(<PromptsScreen />);
        expect(screen.getByText(/^Pinned — callers keep hearing this/)).toBeTruthy();
    });

    it('says callers get the default greeting when every prompt is archived', () => {
        state.prompts = [prompt({ status: 'archived' })];
        render(<PromptsScreen />);
        expect(screen.getByText('The default greeting')).toBeTruthy();
    });

    it('opens the share sheet from a row, and not before a handle is claimed', () => {
        state.prompts = [prompt()];
        const { unmount } = render(<PromptsScreen />);
        fireEvent.click(screen.getByTestId('prompt-share-p1'));
        expect(screen.getByTestId('share-sheet').textContent).toBe('p1');
        unmount();

        // No handle, no public URL — so no button rather than one that 404s.
        state.handle = null;
        render(<PromptsScreen />);
        expect(screen.queryByTestId('prompt-share-p1')).toBeNull();
    });

    it('says why there is no share button, and where to fix it, when no handle is claimed', () => {
        state.prompts = [prompt()];
        state.handle = null;
        render(<PromptsScreen />);
        expect(screen.getByTestId('share-needs-handle')).toBeTruthy();
        fireEvent.click(screen.getByTestId('share-needs-handle-action'));
        expect(router.push).toHaveBeenCalledWith('/settings/profile');
    });

    it('does not show the handle notice once a handle exists, or while the profile is loading', () => {
        state.prompts = [prompt()];
        const { unmount } = render(<PromptsScreen />);
        expect(screen.queryByTestId('share-needs-handle')).toBeNull();
        unmount();

        state.handle = null;
        state.profileLoaded = false;
        render(<PromptsScreen />);
        expect(screen.queryByTestId('share-needs-handle')).toBeNull();
    });

    it('opens the share sheet on arrival from the composer (?share=)', () => {
        state.prompts = [prompt()];
        setParams({ share: 'p1' });
        render(<PromptsScreen />);
        expect(screen.getByTestId('share-sheet').textContent).toBe('p1');
    });

    it('invites a first prompt when there are none, and opens the composer', () => {
        render(<PromptsScreen />);
        expect(screen.getByText('No prompts yet')).toBeTruthy();
        fireEvent.click(screen.getByText('Record your first prompt'));
        expect(router.push).toHaveBeenCalledWith('/prompts/new');
    });

    it('opens the composer from the New prompt button', () => {
        state.prompts = [prompt()];
        render(<PromptsScreen />);
        fireEvent.click(screen.getByText('New prompt'));
        expect(router.push).toHaveBeenCalledWith('/prompts/new');
    });

    it('offers a retry when the list failed to load', () => {
        state.isError = true;
        render(<PromptsScreen />);
        expect(screen.getByText("Couldn't load your prompts")).toBeTruthy();
        expect(screen.getByText('Try again')).toBeTruthy();
    });
});
