import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ReportPromptDialog } from './ReportPromptDialog';

/**
 * The public report dialog (`docs/moderation.md`): it must send nothing until a
 * reason is chosen, send anonymously, and say plainly whether it worked.
 */

function stubFetch(response: () => Promise<Response>) {
    const fetchMock = vi.fn((_url: RequestInfo | URL, _init?: RequestInit) => response());
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}

// `fireEvent`, as `ShareVideoSection.test.tsx` does for its radios: user-event's
// click does not reach a radio inside Radix's dialog under jsdom.
function openDialog() {
    render(<ReportPromptDialog promptId="p1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Report this prompt' }));
}

const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send report' }));

describe('ReportPromptDialog', () => {
    it('will not send until a reason is chosen', async () => {
        const fetchMock = stubFetch(async () => Response.json({ success: true, data: { received: true } }));
        openDialog();

        expect(screen.getByRole('button', { name: 'Send report' })).toBeDisabled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends the reason and details anonymously, then thanks the reporter', async () => {
        const fetchMock = stubFetch(async () => Response.json({ success: true, data: { received: true } }));
        openDialog();

        choose('Harassment or hate');
        fireEvent.change(screen.getByRole('textbox'), { target: { value: '  at 0:42  ' } });
        send();

        expect(await screen.findByText('Thanks for telling us')).toBeInTheDocument();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0]!;
        expect(String(url)).toMatch(/\/reports$/);
        expect(init?.credentials).toBe('omit');
        expect(JSON.parse(String(init?.body))).toEqual({
            subjectType: 'prompt',
            subjectId: 'p1',
            reason: 'rude',
            details: 'at 0:42',
        });
    });

    it('leaves details out when none were written', async () => {
        const fetchMock = stubFetch(async () => Response.json({ success: true, data: { received: true } }));
        openDialog();

        choose('Spam');
        send();

        await screen.findByText('Thanks for telling us');
        expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({
            subjectType: 'prompt',
            subjectId: 'p1',
            reason: 'spam',
        });
    });

    it.each([
        ['an error response', async () => new Response('', { status: 503 })],
        ['a network failure', async () => Promise.reject(new Error('offline'))],
    ])('says so on %s, and keeps the form to try again', async (_label, response) => {
        stubFetch(response);
        openDialog();

        choose('Spam');
        send();

        expect(await screen.findByRole('alert')).toHaveTextContent('The report didn’t send');
        expect(screen.getByRole('button', { name: 'Send report' })).toBeEnabled();
    });
});
