'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { AdminUserEraseResult } from 'shared/api-codecs';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Field } from '@vox-pop/ui/components/ui/field';
import { Notice } from '@vox-pop/ui/components/ui/notice';

/**
 * Erase one account, permanently (`POST /admin/users/:uid/erase`).
 *
 * The operator types the account's handle (or its uid, when it has none) and a
 * reason; both enable the button, and the BFF checks the typed name again, so
 * the guard does not live only here. The BFF also refuses an operator's own
 * account, any account on the admin allowlist, and one still holding a
 * dedicated number; its message is shown as is.
 *
 * Every step of an erasure is idempotent, so a run that stops partway says so
 * and the button stays: pressing it again picks up where it stopped.
 */
export function EraseUserControl({ uid, handle }: { uid: string; handle: string | null }) {
    const api = useAuthenticatedApi();
    const router = useRouter();
    const [confirm, setConfirm] = useState('');
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const expected = handle ?? uid;
    const matches = confirm.trim().replace(/^@/, '').toLowerCase() === expected.replace(/^@/, '').toLowerCase();

    async function run() {
        setBusy(true);
        setError(null);
        try {
            await api.postData<AdminUserEraseResult>(`/admin/users/${encodeURIComponent(uid)}/erase`, {
                confirm: confirm.trim(),
                reason: reason.trim(),
            });
            router.push('/admin/users');
            router.refresh();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'The request failed');
            setBusy(false);
        }
    }

    return (
        <div className="space-y-3 rounded-md border border-destructive/40 bg-card px-4 py-3">
            <p className="text-sm text-muted-foreground">
                Erasing deletes this account&apos;s prompts and replies on Antiphony, other people&apos;s replies
                to its prompts (except replies from a linked AT Protocol identity), its avatars and every row
                Vox Pop keeps about it. It cannot be undone. The audit log keeps the uid and what was removed.
            </p>
            <Field label={handle ? `Type @${handle} to confirm` : `Type ${uid} to confirm`} htmlFor="erase-confirm">
                <Input
                    id="erase-confirm"
                    value={confirm}
                    maxLength={256}
                    autoComplete="off"
                    onChange={(e) => setConfirm(e.target.value)}
                />
            </Field>
            <Field label="Reason" htmlFor="erase-reason">
                <Input
                    id="erase-reason"
                    value={reason}
                    maxLength={500}
                    placeholder="Why you are erasing it"
                    onChange={(e) => setReason(e.target.value)}
                />
            </Field>
            <Button
                size="sm"
                variant="destructive"
                onClick={run}
                isLoading={busy}
                disabled={busy || !matches || reason.trim() === ''}
            >
                Erase account permanently
            </Button>
            {error && <Notice tone="destructive">{error}</Notice>}
        </div>
    );
}
