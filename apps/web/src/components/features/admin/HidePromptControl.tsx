'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { AdminContentVisibilityResult, AdminModeration } from 'shared/api-codecs';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Field } from '@vox-pop/ui/components/ui/field';
import { Notice } from '@vox-pop/ui/components/ui/notice';

/**
 * Hide or restore one prompt (`specs/admin-dashboard.md` § 8).
 *
 * The explanation sits at the button, not in a footnote, because the spec
 * requires the operator to read what the flag can and cannot do before using
 * it: Vox Pop can hide its own surfaces, and nothing more.
 */
export function HidePromptControl({ postId, hidden }: { postId: string; hidden: AdminModeration | null }) {
    const api = useAuthenticatedApi();
    const router = useRouter();
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const hiding = hidden === null;

    async function run() {
        setBusy(true);
        setError(null);
        try {
            await api.postData<AdminContentVisibilityResult>(
                `/admin/content/${encodeURIComponent(postId)}/visibility`,
                { hidden: hiding, reason: reason.trim() },
            );
            setReason('');
            router.refresh();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'The request failed');
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="space-y-3 rounded-md border border-border bg-card px-4 py-3">
            {hiding ? (
                <p className="text-sm">
                    Hidden from Vox Pop surfaces: the prompt page, embeds, link previews and the
                    creator&apos;s public profile, and it stops taking replies. The creator still sees
                    it. <strong>A published prompt may still be visible on the AT Protocol network.</strong>
                </p>
            ) : (
                <p className="text-sm">
                    Hidden {new Date(hidden.hiddenAt).toLocaleString()}
                    {hidden.reason && <>: {hidden.reason}</>}. Restoring makes it public again and
                    lets it take replies.
                </p>
            )}
            <Field label="Reason" htmlFor="visibility-reason">
                <Input
                    id="visibility-reason"
                    value={reason}
                    maxLength={500}
                    placeholder={hiding ? 'Why you are hiding it' : 'Why you are restoring it'}
                    onChange={(e) => setReason(e.target.value)}
                />
            </Field>
            <Button
                size="sm"
                variant={hiding ? 'destructive' : 'default'}
                onClick={run}
                isLoading={busy}
                disabled={busy || reason.trim() === ''}
            >
                {hiding ? 'Hide prompt' : 'Restore prompt'}
            </Button>
            {error && <Notice tone="destructive">{error}</Notice>}
        </div>
    );
}
