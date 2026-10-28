import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { PeopleClient } from './PeopleClient';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DashboardTabProvider } from '@/contexts/DashboardTabContext';
import type { PersonDrillIn } from '@/lib/person-drill-in';
import type { EnrichedReplier } from 'shared/types/views';
import { personWithHandle, personWithoutHandle, wirePage, wirePrompt } from '@/test/person-prompt-fixtures';

vi.mock('@/components/layout/WorkspaceLayout', () => ({
    WorkspaceLayout: ({ listPane, detailPane }: { listPane: React.ReactNode; detailPane: React.ReactNode }) => (
        <div data-testid="mock-two-pane">
            <div data-testid="list-slot">{listPane}</div>
            <div data-testid="detail-slot">{detailPane}</div>
        </div>
    )
}));

function Wrapper({ children }: { children: React.ReactNode }) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return (
        <QueryClientProvider client={queryClient}>
            {children}
        </QueryClientProvider>
    );
}

describe('PeopleClient', () => {
    const mockProps = {
        enrichedRepliers: [],
    };

    it('renders the 2-pane shell with empty state copy in the list slot', () => {
        render(<PeopleClient {...mockProps} />, { wrapper: Wrapper });
        expect(screen.getByText(/Your audience lives here/i)).toBeDefined();
        // Detail pane is dynamically loaded; the layout shell renders synchronously.
        expect(screen.getByTestId('mock-two-pane')).toBeDefined();
    });
});

// ---------------------------------------------------------------------------
// The drill-in into a person's own prompts
// (`specs/drafts/relationship-prompt-depth.md` § 4.2, § 4.3).
// ---------------------------------------------------------------------------

const mockGetData = vi.fn();
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => mockApi,
}));
// Stable reference, like the real memoized hook.
const mockApi = { getData: (...args: unknown[]) => mockGetData(...args), post: vi.fn(), get: vi.fn() };

vi.mock('./NotesField', () => ({
    NotesField: ({ initialValue }: { initialValue: string }) => <div data-testid="notes-field">{initialValue}</div>,
}));

// The signed-in creator viewing the drill-in. `mockViewerUid` lets a test be
// the prompt's author instead.
let mockViewerUid = 'creator-uid';
vi.mock('@vox-pop/web-auth/components/auth/auth-adapter-scope', async (orig) => ({
    ...(await orig<typeof import('@vox-pop/web-auth/components/auth/auth-adapter-scope')>()),
    useAuthState: () => ({ status: 'signed-in', user: { uid: mockViewerUid } }),
}));

const SECRET_NOTE = 'private note about alice';
const SECRET_TAG = 'vip-lead';

function mockBff() {
    mockGetData.mockImplementation(async (path: string) => {
        if (path.startsWith('/prompts/by-author/alice-uid')) {
            return wirePage([
                wirePrompt('p1', 'alice-uid', 'Newest prompt', 2),
                wirePrompt('p2', 'alice-uid', 'Older prompt', 1),
            ]);
        }
        if (path === '/prompts/p2') return wirePrompt('p2', 'alice-uid', 'Older prompt', 1);
        if (path === '/prompts/not-hers') return wirePrompt('not-hers', 'someone-else', 'Not hers');
        if (path.includes('/notes')) return { notes: SECRET_NOTE, tags: [SECRET_TAG], displayName: '' };
        if (path.includes('/feed')) return { items: [], nextCursor: null };
        if (path.startsWith('/prompts')) return { items: [], nextCursor: null };
        return {};
    });
}

const detail = () => within(screen.getByTestId('detail-slot'));
const params = () => new URLSearchParams(window.location.search);

function renderPeople(
    props: { initialPersonId?: string; initialDrillIn?: PersonDrillIn; repliers?: EnrichedReplier[] } = {},
    resetNonce = 0,
) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ui = (nonce: number) => (
        <QueryClientProvider client={queryClient}>
            <DashboardTabProvider value={{ activeTab: 'relationships', switchTab: vi.fn(), resetNonce: nonce, openInDashboard: vi.fn() }}>
                <PeopleClient
                    enrichedRepliers={props.repliers ?? [personWithHandle(), personWithoutHandle('')]}
                    initialPersonId={props.initialPersonId}
                    initialDrillIn={props.initialDrillIn}
                />
            </DashboardTabProvider>
        </QueryClientProvider>
    );
    const utils = render(ui(resetNonce));
    return { ...utils, rerenderWithNonce: (n: number) => utils.rerender(ui(n)) };
}

/** Put the URL where browser Back/forward would land, and fire what the browser fires. */
function popTo(search: string) {
    window.history.replaceState(null, '', `/${search}`);
    act(() => {
        fireEvent.popState(window);
    });
}

/** Nothing from the private side of the relationship, at any drill-in level (§ 4.3). */
function expectOnlyPublicData() {
    const text = screen.getByTestId('detail-slot').textContent ?? '';
    for (const leaked of ['555', '123-4567', 'Phone', SECRET_NOTE, SECRET_TAG, 'Activity', 'Notes', 'Tags', 'Contact info', '@']) {
        expect(text, `drill-in rendered "${leaked}"`).not.toContain(leaked);
    }
}

describe('PeopleClient — drill-in into their prompts', () => {
    beforeEach(() => {
        mockGetData.mockReset();
        mockBff();
        mockViewerUid = 'creator-uid';
        window.history.replaceState(null, '', '/?tab=relationships&person=alice');
    });

    it('walks person → list → prompt and back one level at a time, one history entry per level', async () => {
        renderPeople({ initialPersonId: 'alice' });
        const start = window.history.length;

        fireEvent.click(await detail().findByTestId('person-prompts-see-all'));
        expect(await detail().findByTestId('person-prompts-panel')).toBeDefined();
        expect(params().get('view')).toBe('prompts');
        expect(params().get('person')).toBe('alice');
        expect(window.history.length).toBe(start + 1);
        expect(await detail().findByText('Newest prompt')).toBeDefined();
        expectOnlyPublicData();

        fireEvent.click(detail().getByText('Older prompt'));
        expect(await detail().findByTestId('person-prompt-detail-panel')).toBeDefined();
        expect(params().get('theirPromptId')).toBe('p2');
        expect(window.history.length).toBe(start + 2);
        expect(await detail().findByText('1 reply')).toBeDefined();
        expect(detail().getByRole('button', { name: /play/i })).toBeDefined();
        expectOnlyPublicData();
        // Links out to apps/public, in a new tab: their profile and this prompt.
        const promptLink = detail().getByTestId('person-prompt-public-link');
        expect(promptLink.getAttribute('href')).toMatch(/\/@alice\/p2$/);
        expect(promptLink.getAttribute('target')).toBe('_blank');
        expect(promptLink.getAttribute('rel')).toContain('noopener');
        expect(detail().getByTestId('person-public-profile-link').getAttribute('href')).toMatch(/\/@alice$/);

        fireEvent.click(detail().getByRole('button', { name: "Back to Alice's prompts" }));
        expect(await detail().findByTestId('person-prompts-panel')).toBeDefined();
        expect(params().get('theirPromptId')).toBeNull();
        expect(params().get('view')).toBe('prompts');

        fireEvent.click(detail().getByRole('button', { name: 'Back to Alice' }));
        expect(await detail().findByText('Contact info')).toBeDefined();
        expect(params().get('view')).toBeNull();
        expect(params().get('person')).toBe('alice');
    });

    it('a prompt row on the profile pushes the list first, so Back lands on the list', async () => {
        renderPeople({ initialPersonId: 'alice' });
        const start = window.history.length;

        const section = await detail().findByTestId('person-prompts-section');
        fireEvent.click(within(section).getByText('Older prompt'));

        expect(await detail().findByTestId('person-prompt-detail-panel')).toBeDefined();
        expect(window.history.length).toBe(start + 2);
        expect(params().get('view')).toBe('prompts');
        expect(params().get('theirPromptId')).toBe('p2');
    });

    it('follows browser Back and Forward through the levels', async () => {
        renderPeople({ initialPersonId: 'alice', initialDrillIn: { view: 'prompts', theirPromptId: 'p2' } });
        expect(await detail().findByTestId('person-prompt-detail-panel')).toBeDefined();

        popTo('?tab=relationships&person=alice&view=prompts');
        expect(await detail().findByTestId('person-prompts-panel')).toBeDefined();

        popTo('?tab=relationships&person=alice');
        expect(await detail().findByText('Contact info')).toBeDefined();

        popTo('?tab=relationships&person=alice&view=prompts&theirPromptId=p2');
        expect(await detail().findByTestId('person-prompt-detail-panel')).toBeDefined();
    });

    it('deep-links straight to a level from the URL', async () => {
        renderPeople({ initialPersonId: 'alice', initialDrillIn: { view: 'prompts', theirPromptId: null } });
        expect(await detail().findByText('Newest prompt')).toBeDefined();
        expect(detail().getByText("Alice's prompts")).toBeDefined();
    });

    it('starts a newly selected person at their profile, leaving the previous entry intact', async () => {
        window.history.replaceState(null, '', '/?tab=relationships&person=alice&view=prompts');
        renderPeople({ initialPersonId: 'alice', initialDrillIn: { view: 'prompts', theirPromptId: null } });
        await detail().findByTestId('person-prompts-panel');

        fireEvent.click(within(screen.getByTestId('list-slot')).getByText('Anonymous'));

        expect(params().get('person')).toBe('caller-uid');
        expect(params().get('view')).toBeNull();
        expect(await detail().findByText('Contact info')).toBeDefined();
    });

    it('ignores a hand-edited drill-in on a contact with no handle', async () => {
        renderPeople({ initialPersonId: 'caller-uid', initialDrillIn: { view: 'prompts', theirPromptId: 'p2' } });
        expect(await detail().findByText('Contact info')).toBeDefined();
        expect(mockGetData.mock.calls.some(([p]) => String(p).includes('by-author') || p === '/prompts/p2')).toBe(false);
    });

    it("refuses a hand-edited theirPromptId that is not this person's", async () => {
        renderPeople({ initialPersonId: 'alice', initialDrillIn: { view: 'prompts', theirPromptId: 'not-hers' } });
        expect(await detail().findByText('Prompt not available')).toBeDefined();
        expect(detail().queryByText('Not hers')).toBeNull();
    });

    it('a tab-tap reset drops the drill-in along with the selection', async () => {
        const { rerenderWithNonce } = renderPeople({
            initialPersonId: 'alice',
            initialDrillIn: { view: 'prompts', theirPromptId: null },
        });
        await detail().findByTestId('person-prompts-panel');

        rerenderWithNonce(1);

        expect(await detail().findByText('Select a Contact')).toBeDefined();
    });

    it('offers a recorder on their prompt, and never on your own', async () => {
        renderPeople({ initialPersonId: 'alice', initialDrillIn: { view: 'prompts', theirPromptId: 'p2' } });
        expect(await detail().findByTestId('their-prompt-reply')).toBeDefined();
        expect(detail().getByText('Tap to record a reply to Alice.')).toBeDefined();
    });

    it('hides the recorder when the viewer wrote the prompt', async () => {
        mockViewerUid = 'alice-uid';
        renderPeople({ initialPersonId: 'alice', initialDrillIn: { view: 'prompts', theirPromptId: 'p2' } });
        expect(await detail().findByText('Older prompt', { selector: 'h2' })).toBeDefined();
        expect(detail().queryByTestId('their-prompt-reply')).toBeNull();
    });
});
