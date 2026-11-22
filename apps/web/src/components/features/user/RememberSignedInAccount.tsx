'use client';

import { useEffect } from 'react';
import {
    SIGNED_IN_ACCOUNT_COOKIE,
    decodeSignedInAccount,
    getRecentAccounts,
} from '@/lib/atproto/recent-accounts';

/**
 * Stores the account a sign-in just completed for, so /login can offer it as a
 * one-tap card next time. See `lib/atproto/recent-accounts.ts` for why the
 * signal is a cookie the callback sets rather than what was typed.
 *
 * Renders nothing. Runs once per page load; the cookie is deleted as soon as
 * it is read, so a reload doesn't repeat the profile lookup.
 */
export default function RememberSignedInAccount() {
    useEffect(() => {
        const raw = readCookie(SIGNED_IN_ACCOUNT_COOKIE);
        if (raw === null) return;
        document.cookie = `${SIGNED_IN_ACCOUNT_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`;
        const account = decodeSignedInAccount(raw);
        if (account) void getRecentAccounts().remember(account);
    }, []);
    return null;
}

function readCookie(name: string): string | null {
    for (const part of document.cookie.split(';')) {
        const [key, ...rest] = part.trim().split('=');
        if (key === name) return rest.join('=');
    }
    return null;
}
