import React, { useId, useState } from 'react';
import { Flag } from 'lucide-react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@vox-pop/ui/components/ui/dialog';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Textarea } from '@vox-pop/ui/components/ui/textarea';
import { MetaLabel } from '@vox-pop/ui/components/ui/meta-label';
import { resolveBase } from '@vox-pop/bff-client/client';
import {
    REPORT_DETAILS_MAX_LENGTH,
    REPORT_REASONS,
    REPORT_REASON_LABELS,
    type ReportReason,
} from 'shared/types/reports';

/**
 * "Report this prompt": the public half of `docs/moderation.md`.
 *
 * Anyone who can see a prompt can report it, signed in or not, and the report
 * is anonymous: the request is sent without credentials, so not even a session
 * cookie travels with it. The dialog says so, and says what happens next, so a
 * reporter isn't left wondering whether the creator will see their name.
 *
 * Deliberately quiet in the page: an icon beside Share, labelled on wider
 * screens. It is there for the few who need it, not a call to action.
 */

type SendState = 'idle' | 'sending' | 'sent' | 'error';

/** POST the report. Resolves to whether it was received. */
async function sendReport(promptId: string, reason: ReportReason, details: string): Promise<boolean> {
    try {
        const res = await fetch(`${resolveBase()}/reports`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                subjectType: 'prompt',
                subjectId: promptId,
                reason,
                ...(details.trim() ? { details: details.trim() } : {}),
            }),
            // Anonymous by design; see the module note.
            credentials: 'omit',
        });
        return res.ok;
    } catch {
        return false;
    }
}

export function ReportPromptDialog({ promptId }: { promptId: string }) {
    const [open, setOpen] = useState(false);
    const [reason, setReason] = useState<ReportReason | null>(null);
    const [details, setDetails] = useState('');
    const [state, setState] = useState<SendState>('idle');
    const detailsId = useId();
    const legendId = useId();

    const reset = () => {
        setReason(null);
        setDetails('');
        setState('idle');
    };

    const onOpenChange = (next: boolean) => {
        setOpen(next);
        // Start clean next time, but not while the closing animation still shows "Thanks".
        if (!next) setTimeout(reset, 200);
    };

    const onSubmit = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!reason || state === 'sending') return;
        setState('sending');
        setState((await sendReport(promptId, reason, details)) ? 'sent' : 'error');
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogTrigger asChild>
                <button
                    type="button"
                    className="pointer-events-auto inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-xs text-ink-muted hover:text-ink-strong hover:bg-surface-sunken/60 transition-colors"
                    aria-label="Report this prompt"
                    data-testid="public-prompt-report-button"
                >
                    <Flag className="h-4 w-4" aria-hidden="true" />
                    <MetaLabel className="hidden sm:inline text-current">Report</MetaLabel>
                </button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
                {state === 'sent' ? (
                    <>
                        <DialogHeader>
                            <DialogTitle>Thanks for telling us</DialogTitle>
                            <DialogDescription>
                                A person at Vox Pop will look at this prompt and take it down if it breaks
                                the rules. We don&rsquo;t tell the creator who reported it.
                            </DialogDescription>
                        </DialogHeader>
                        <DialogFooter>
                            <Button type="button" onClick={() => onOpenChange(false)}>
                                Done
                            </Button>
                        </DialogFooter>
                    </>
                ) : (
                    <form onSubmit={onSubmit} className="flex flex-col gap-4">
                        <DialogHeader>
                            <DialogTitle>Report this prompt</DialogTitle>
                            <DialogDescription>
                                Reports are anonymous: the creator isn&rsquo;t told who sent one. A person at
                                Vox Pop reviews every report.
                            </DialogDescription>
                        </DialogHeader>

                        <fieldset aria-labelledby={legendId} className="flex flex-col gap-2">
                            <legend id={legendId} className="mb-1 text-sm font-medium text-ink-strong">
                                What&rsquo;s wrong with it?
                            </legend>
                            {REPORT_REASONS.map((r) => (
                                <label
                                    key={r}
                                    className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-rule px-3 text-sm text-ink-strong has-[:checked]:border-ink-strong"
                                >
                                    <input
                                        type="radio"
                                        name="report-reason"
                                        value={r}
                                        checked={reason === r}
                                        onChange={() => setReason(r)}
                                        className="accent-current"
                                    />
                                    {REPORT_REASON_LABELS[r]}
                                </label>
                            ))}
                        </fieldset>

                        <div className="flex flex-col gap-1.5">
                            <label htmlFor={detailsId} className="text-sm font-medium text-ink-strong">
                                Anything else we should know? <span className="text-ink-muted">(optional)</span>
                            </label>
                            <Textarea
                                id={detailsId}
                                value={details}
                                onChange={(e) => setDetails(e.target.value)}
                                maxLength={REPORT_DETAILS_MAX_LENGTH}
                                rows={3}
                                placeholder="For example, where in the audio it happens."
                            />
                        </div>

                        {state === 'error' && (
                            <p role="alert" className="text-sm text-destructive">
                                The report didn&rsquo;t send. Please try again in a moment.
                            </p>
                        )}

                        <DialogFooter>
                            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                                Cancel
                            </Button>
                            <Button type="submit" disabled={!reason || state === 'sending'}>
                                {state === 'sending' ? 'Sending…' : 'Send report'}
                            </Button>
                        </DialogFooter>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}
