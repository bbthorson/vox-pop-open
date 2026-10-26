import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { EnrichedReplier, ProfileView } from 'shared/types/views';
import { PersonDetailPanel } from './PersonDetailPanel';
import { personWithHandle, personWithoutHandle, wirePage, wirePrompt } from '@/test/person-prompt-fixtures';

const mockGet = vi.fn();
const mockPost = vi.fn();
// PersonDetailPanel reads its client from `useAuthenticatedApi()` (Phase C).
// Return a STABLE reference (matching production's memoized hook) so the
// panel's `useCallback`s keyed on `authenticatedApi` don't re-create each
// render. (`mock`-prefixed so vitest allows it inside the hoisted factory.)
const mockAuthenticatedApi = {
    get: mockGet,
    getData: mockGet,
    patchData: vi.fn(),
    post: mockPost,
    patch: vi.fn(),
    // CRM notes/tags at `/people/{targetUid}/notes` are BFF reads like the rest
    // — they used to go through a `.relationships` sub-client pointed at a
    // separate origin. The path-keyed `mockGet`/`mockPost` implementations
    // cover the activity (`/replies`) and notes (`/notes`) calls alike.
};
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => mockAuthenticatedApi,
}));

// NotesField does its own debounce + save; just stub it to its initialValue
// so this test focuses on the panel structure rather than re-asserting notes.
vi.mock('../NotesField', () => ({
    NotesField: ({ initialValue }: { initialValue: string }) => (
        <div data-testid="notes-field">{initialValue}</div>
    ),
}));

function makePerson(): EnrichedReplier {
    return {
        profile: {
            id: 'p-1',
            handle: 'alice',
            displayName: 'Alice',
            bio: 'audio enthusiast',
            createdAt: new Date('2025-12-01'),
        } as unknown as ProfileView,
        totalReplies: 7,
        firstReplyAt: new Date('2026-01-15').toISOString(),
        lastReplyDate: new Date('2026-05-10').toISOString(),
        phoneNumber: null,
    } as unknown as EnrichedReplier;
}

/**
 * The row Phase 1 exists for: a caller-ID voicemail mints a `users/` doc with
 * `handle: ''` (`ensureUserForPhone`), so the person has a uid and a phone
 * number and nothing to call them by.
 */
function makeUnnamedCaller(): EnrichedReplier {
    return {
        profile: { id: 'phone-1', handle: '', createdAt: new Date('2026-01-01') } as unknown as ProfileView,
        totalReplies: 2,
        firstReplyAt: new Date('2026-01-15').toISOString(),
        lastReplyDate: new Date('2026-05-10').toISOString(),
        phoneNumber: '+15551234567',
    } as unknown as EnrichedReplier;
}

function Wrapper({ children }: { children: React.ReactNode }) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe('PersonDetailPanel', () => {
    beforeEach(() => {
        mockGet.mockReset();
        mockPost.mockReset();
    });

    it('renders the empty state when no person is selected', () => {
        render(<PersonDetailPanel person={null} />, { wrapper: Wrapper });

        expect(screen.getByText('Select a Contact')).toBeDefined();
    });

    it('renders profile header + contact info + sections when a person is selected', async () => {
        // The panel fires three queries on mount: the activity feed
        // (`/replies/feed?authorUid=`), the prompt-title map (`/prompts`),
        // and the relationships notes (`/notes`). Key the mock by path.
        mockGet.mockImplementation(async (path: string) => {
            if (path.includes('/feed')) return { items: [], nextCursor: null };
            if (path.includes('/prompts')) return { items: [], nextCursor: null };
            if (path.includes('/notes')) return { notes: 'first impression: great voice', tags: ['lead', 'follow-up'] };
            return {};
        });

        render(<PersonDetailPanel person={makePerson()} />, { wrapper: Wrapper });

        // Header: handle + bio.
        expect(await screen.findByText('alice')).toBeDefined();
        expect(screen.getByText('audio enthusiast')).toBeDefined();

        // Contact info section labels.
        expect(screen.getByText('Total replies')).toBeDefined();
        expect(screen.getByText('First contact')).toBeDefined();

        // Tags rendered from the notes query.
        await waitFor(() => expect(screen.getByText('lead')).toBeDefined());
        expect(screen.getByText('follow-up')).toBeDefined();

        // Notes field renders with the seeded value via the stub.
        expect(screen.getByTestId('notes-field')).toHaveTextContent('first impression: great voice');
    });

    it("masks a caller's number until the creator reveals it", async () => {
        mockGet.mockImplementation(async (path: string) => {
            if (path.includes('/feed')) return { items: [], nextCursor: null };
            if (path.includes('/prompts')) return { items: [], nextCursor: null };
            if (path.includes('/notes')) return { notes: '', tags: [] };
            return {};
        });
        render(<PersonDetailPanel person={makeUnnamedCaller()} />, { wrapper: Wrapper });

        // Header and contact row both show only the last four digits.
        expect(await screen.findAllByText('···4567')).toHaveLength(2);
        expect(screen.queryByText(/555.*123/)).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Show phone number' }));
        expect(screen.getByText('(555) 123-4567')).toBeDefined();

        fireEvent.click(screen.getByRole('button', { name: 'Hide phone number' }));
        expect(screen.queryByText('(555) 123-4567')).toBeNull();
    });

    describe('naming a contact', () => {
        beforeEach(() => {
            mockGet.mockImplementation(async (path: string) => {
                if (path.includes('/feed')) return { items: [], nextCursor: null };
                if (path.includes('/prompts')) return { items: [], nextCursor: null };
                if (path.includes('/notes')) return { notes: 'called about the show', tags: ['lead'], displayName: '' };
                return {};
            });
        });

        it('writes only the label, leaving notes and tags untouched', async () => {
            mockPost.mockResolvedValue({});
            render(<PersonDetailPanel person={makeUnnamedCaller()} />, { wrapper: Wrapper });

            // Before: nothing to call them by but their number. Scoped to the
            // body heading — the panel header now titles itself with the same
            // label, so a bare text query matches twice.
            expect(await screen.findByRole('heading', { name: 'Anonymous' })).toBeDefined();

            const input = await screen.findByLabelText('Contact name');
            fireEvent.change(input, { target: { value: '  Jane from the meetup  ' } });
            fireEvent.blur(input);

            await waitFor(() =>
                // Trimmed, and a label-only body — a rename must not restate
                // (and so risk clobbering) the notes the autosave owns.
                expect(mockPost).toHaveBeenCalledWith('/people/phone-1/notes', {
                    displayName: 'Jane from the meetup',
                }),
            );

            // The header re-renders from the same value it just saved, without
            // waiting for a refetch — in both places the label now appears: the
            // panel header's title and the body heading.
            expect(await screen.findByRole('heading', { name: 'Jane from the meetup' })).toBeDefined();
            expect(screen.getAllByText('Jane from the meetup')).toHaveLength(2);
        });

        it('does not write when the field is blurred unchanged', async () => {
            mockPost.mockResolvedValue({});
            render(<PersonDetailPanel person={makeUnnamedCaller()} />, { wrapper: Wrapper });

            const input = await screen.findByLabelText('Contact name');
            fireEvent.blur(input);

            // Tabbing through the field is not an edit. This is also what keeps
            // the shared 20/min bucket free for the autosaves that need it.
            await waitFor(() => expect(screen.getByText('Notes')).toBeDefined());
            expect(mockPost).not.toHaveBeenCalled();
        });

        it('keeps the failed name visible with a retry rather than dropping it', async () => {
            mockPost.mockRejectedValue(new Error('offline'));
            render(<PersonDetailPanel person={makeUnnamedCaller()} />, { wrapper: Wrapper });

            const input = await screen.findByLabelText('Contact name');
            fireEvent.change(input, { target: { value: 'Jane' } });
            fireEvent.blur(input);

            expect(await screen.findByText("Couldn't save")).toBeDefined();
            expect(screen.getByRole('button', { name: 'Retry' })).toBeDefined();
            // The text the user typed is still in the field to retry from — a
            // failed save must never look like a successful one.
            expect((input as HTMLInputElement).value).toBe('Jane');
        });
    });

    // The panel reads the BFF, so these fixtures are Antiphony WIRE shapes
    // (uri/cid/record.text), not legacy views — `bff-reads.ts` adapts them on the
    // way into React Query. A fixture in the legacy shape would fail the adapter's
    // zod parse and be silently dropped, which is exactly the failure mode the
    // adaptation exists to prevent.
    it('renders the activity timeline pointing at the Replies tab (not the retired Prompts tab)', async () => {
        const replyWire = {
            uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/r-1',
            cid: 'cid-r1',
            kind: 'reply',
            authorId: 'p-1',
            author: { id: 'p-1', handle: 'alice' },
            record: {
                text: '',
                createdAt: '2026-05-10T00:00:00.000Z',
                reply: {
                    root: { uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/p-42', cid: 'cid-p42' },
                    parent: { uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/p-42', cid: 'cid-p42' },
                },
            },
            viewer: { isAuthor: false, canReply: true },
            transcription: 'A short transcript',
            isRead: true,
            status: 'live',
        };
        const promptWire = {
            uri: 'at://did:web:voxpop.audio/dev.antiphony.audio.post/p-42',
            cid: 'cid-p42',
            kind: 'prompt',
            authorId: 'owner',
            record: { text: 'My great prompt', title: 'My great prompt', createdAt: '2026-05-01T00:00:00.000Z' },
            viewer: { isAuthor: true, canReply: true },
            replyCount: 1,
            status: 'live',
        };

        mockGet.mockImplementation(async (path: string) => {
            if (path.includes('/feed')) return { items: [replyWire], nextCursor: null };
            // Alice's own prompts (the Prompts section) are not under test here.
            if (path.includes('/by-author/')) return { items: [], nextCursor: null };
            if (path.includes('/prompts')) return { items: [promptWire], nextCursor: null };
            if (path.includes('/notes')) return { notes: '', tags: [] };
            return {};
        });

        render(<PersonDetailPanel person={makePerson()} />, { wrapper: Wrapper });

        // Timeline row shows the prompt title.
        const promptLabel = await screen.findByText('My great prompt');
        expect(promptLabel).toBeDefined();

        // Link target is the Replies tab — Phase 6 retires ?tab=prompts.
        const link = promptLabel.closest('a');
        expect(link).not.toBeNull();
        expect(link?.getAttribute('href')).toContain('?tab=inbox');
        expect(link?.getAttribute('href')).toContain('promptId=p-42');
        expect(link?.getAttribute('href')).toContain('replyId=r-1');
    });
});

/**
 * The "Prompts" section (`specs/drafts/relationship-prompt-depth.md` § 4.1):
 * shown for someone with a handle and live prompts, and otherwise absent —
 * never an error, never an empty section.
 */
describe('PersonDetailPanel — Prompts section', () => {
    const byAuthorCalls = () => mockGet.mock.calls.map(([p]) => String(p)).filter((p) => p.includes('/by-author/'));

    function mockReads(byAuthor: () => Promise<unknown>) {
        mockGet.mockImplementation(async (path: string) => {
            if (path.includes('/by-author/')) return byAuthor();
            if (path.includes('/feed')) return { items: [], nextCursor: null };
            if (path.includes('/prompts')) return { items: [], nextCursor: null };
            if (path.includes('/notes')) return { notes: '', tags: [] };
            return {};
        });
    }

    beforeEach(() => {
        mockGet.mockReset();
        mockPost.mockReset();
    });

    it('lists the three newest with title, age and reply count, plus See all, below Contact info', async () => {
        mockReads(async () =>
            wirePage([
                wirePrompt('p1', 'alice-uid', 'First prompt', 1),
                wirePrompt('p2', 'alice-uid', 'Second prompt', 5),
                wirePrompt('p3', 'alice-uid', 'Third prompt', 0),
            ]),
        );
        const onSeeAll = vi.fn();
        const onOpen = vi.fn();
        render(<PersonDetailPanel person={personWithHandle()} onSeeAllPrompts={onSeeAll} onOpenPrompt={onOpen} />, {
            wrapper: Wrapper,
        });

        const section = await screen.findByTestId('person-prompts-section');
        expect(screen.getByTestId('person-public-profile-link').getAttribute('href')).toMatch(/\/@alice$/);
        expect(section).toHaveTextContent('First prompt');
        expect(section).toHaveTextContent('1 reply');
        expect(section).toHaveTextContent('5 replies');
        expect(section).toHaveTextContent(/ago/);
        expect(byAuthorCalls()).toEqual(['/prompts/by-author/alice-uid?limit=3']);

        // Below Contact info, as the spec places it.
        const contact = screen.getByText('Contact info');
        expect(contact.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        fireEvent.click(screen.getByText('Second prompt'));
        expect(onOpen).toHaveBeenCalledWith('p2');
        fireEvent.click(screen.getByTestId('person-prompts-see-all'));
        expect(onSeeAll).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['no handle', personWithoutHandle(undefined)],
        ['an empty-string handle (caller-ID contact)', personWithoutHandle('')],
    ])('renders nothing and fetches nothing for %s', async (_name, person) => {
        mockReads(async () => wirePage([wirePrompt('p1', 'caller-uid', 'Should not show')]));
        render(<PersonDetailPanel person={person} />, { wrapper: Wrapper });

        await screen.findByText('Contact info');
        await waitFor(() => expect(mockGet.mock.calls.some(([p]) => String(p).includes('/notes'))).toBe(true));
        expect(byAuthorCalls()).toEqual([]);
        expect(screen.queryByTestId('person-prompts-section')).toBeNull();
        // No public account, so no public page to link to.
        expect(screen.queryByTestId('person-public-profile-link')).toBeNull();
    });

    it('renders nothing when they have no live prompts', async () => {
        mockReads(async () => wirePage([]));
        render(<PersonDetailPanel person={personWithHandle()} />, { wrapper: Wrapper });

        await waitFor(() => expect(byAuthorCalls()).toHaveLength(1));
        expect(screen.queryByTestId('person-prompts-section')).toBeNull();
        expect(screen.queryByText('Prompts')).toBeNull();
    });

    it('renders nothing, and no error, when the read fails', async () => {
        mockReads(async () => {
            throw new Error('BFF down');
        });
        render(<PersonDetailPanel person={personWithHandle()} />, { wrapper: Wrapper });

        // One retry, then the query settles in error.
        await waitFor(() => expect(byAuthorCalls().length).toBeGreaterThanOrEqual(2), { timeout: 4000 });
        expect(screen.queryByTestId('person-prompts-section')).toBeNull();
        // The rest of the panel is untouched.
        expect(screen.getByText('Contact info')).toBeDefined();
        expect(screen.queryByText(/couldn't load/i)).toBeNull();
    });
});

