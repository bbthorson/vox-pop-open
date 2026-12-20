import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ResolveReportControl } from './ResolveReportControl';

/** Resolving a prompt's reports from the Reports screen (`docs/moderation.md`). */

const postData = vi.fn();
const refresh = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => ({ postData }),
}));

const typeReason = (value: string) =>
    fireEvent.change(screen.getByPlaceholderText('Reason (kept in the audit log)'), { target: { value } });

describe('ResolveReportControl', () => {
    it('needs a reason before either action', () => {
        render(<ResolveReportControl subjectId="p1" alreadyHidden={false} />);

        expect(screen.getByRole('button', { name: 'Hide prompt' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Dismiss' })).toBeDisabled();
    });

    it.each([
        ['Hide prompt', 'hide'],
        ['Dismiss', 'dismiss'],
    ])('%s posts the action and the trimmed reason, then refreshes', async (button, action) => {
        postData.mockResolvedValueOnce({ subjectType: 'prompt', subjectId: 'p1', action, resolved: 2 });
        render(<ResolveReportControl subjectId="p1" alreadyHidden={false} />);

        typeReason('  spam wave  ');
        fireEvent.click(screen.getByRole('button', { name: button }));

        await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
        expect(postData).toHaveBeenCalledWith('/admin/reports/prompt/p1/resolve', { action, reason: 'spam wave' });
    });

    it('offers to close as hidden when the prompt is already down', () => {
        render(<ResolveReportControl subjectId="p1" alreadyHidden />);

        expect(screen.getByRole('button', { name: 'Close as hidden' })).toBeInTheDocument();
    });

    it('says when someone else already handled them', async () => {
        postData.mockResolvedValueOnce({ subjectType: 'prompt', subjectId: 'p1', action: 'dismiss', resolved: 0 });
        render(<ResolveReportControl subjectId="p1" alreadyHidden={false} />);

        typeReason('dupe');
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

        expect(await screen.findByText('These reports were already handled.')).toBeInTheDocument();
    });

    it('shows the error when the request fails', async () => {
        postData.mockRejectedValueOnce(new Error('The audit log is unavailable, so the action was not taken'));
        render(<ResolveReportControl subjectId="p1" alreadyHidden={false} />);

        typeReason('x');
        fireEvent.click(screen.getByRole('button', { name: 'Hide prompt' }));

        expect(await screen.findByText(/audit log is unavailable/)).toBeInTheDocument();
    });
});
