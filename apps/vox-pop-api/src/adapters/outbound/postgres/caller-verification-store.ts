import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { blindIndex } from '../../../lib/pii-crypto.js';
import { parseRows, sqlDate } from '../../../lib/sql-rows.js';
import { promoteOrMergeByPhoneHash } from './user-auth.js';

/**
 * Storage for post-call caller-ID verification tokens and SMS opt-outs
 * (`specs/future/atproto-first-replies.md` § 3.4, migration 0031).
 */

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const TokenRowSchema = z.object({
    token: z.string(),
    phone_hash: z.string(),
    unverified_uid: z.string(),
    prompt_post_id: z.string(),
    creator_handle: z.string().nullable(),
    expires_at: sqlDate,
    verified_at: sqlDate.nullable(),
});

export async function isSmsOptedOut(phoneNumber: string): Promise<boolean> {
    const phoneHash = await blindIndex('users.phone', phoneNumber);
    const rows = (await getSql()`
        SELECT 1 AS ok FROM sms_opt_outs WHERE phone_hash = ${phoneHash} LIMIT 1
    `) as unknown[];
    return rows.length > 0;
}

export async function setSmsOptOut(phoneNumber: string, optedOut: boolean): Promise<void> {
    const phoneHash = await blindIndex('users.phone', phoneNumber);
    if (optedOut) {
        await getSql()`
            INSERT INTO sms_opt_outs (phone_hash, opted_out_at)
            VALUES (${phoneHash}, now())
            ON CONFLICT (phone_hash) DO NOTHING
        `;
    } else {
        await getSql()`DELETE FROM sms_opt_outs WHERE phone_hash = ${phoneHash}`;
    }
}

export async function startCallerVerification(input: {
    phoneNumber: string;
    unverifiedUid: string;
    promptPostId: string;
    creatorHandle?: string;
}): Promise<{ optedOut: true } | { optedOut: false; token: string }> {
    const phoneHash = await blindIndex('users.phone', input.phoneNumber);
    const opted = (await getSql()`
        SELECT 1 AS ok FROM sms_opt_outs WHERE phone_hash = ${phoneHash} LIMIT 1
    `) as unknown[];
    if (opted.length > 0) return { optedOut: true };

    const token = randomBytes(18).toString('base64url');
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString();
    await getSql()`
        INSERT INTO caller_verifications (
            token, phone_hash, unverified_uid, prompt_post_id, creator_handle, expires_at
        )
        VALUES (
            ${token},
            ${phoneHash},
            ${input.unverifiedUid},
            ${input.promptPostId},
            ${input.creatorHandle ?? null},
            ${expiresAt}::timestamptz
        )
    `;
    return { optedOut: false, token };
}

export type VerificationStatus = {
    status: 'pending' | 'verified' | 'expired';
    creatorHandle: string | null;
};

export async function getCallerVerification(token: string): Promise<VerificationStatus | null> {
    const rows = parseRows(TokenRowSchema, await getSql()`
        SELECT token, phone_hash, unverified_uid, prompt_post_id, creator_handle, expires_at, verified_at
        FROM caller_verifications
        WHERE token = ${token}
    `);
    const row = rows[0];
    if (!row) return null;
    if (row.verified_at) return { status: 'verified', creatorHandle: row.creator_handle };
    if (Date.now() > row.expires_at.getTime()) {
        return { status: 'expired', creatorHandle: row.creator_handle };
    }
    return { status: 'pending', creatorHandle: row.creator_handle };
}

export async function confirmCallerVerificationToken(
    token: string,
): Promise<{ status: 'verified' | 'expired' | 'not_found' }> {
    const rows = parseRows(TokenRowSchema, await getSql()`
        SELECT token, phone_hash, unverified_uid, prompt_post_id, creator_handle, expires_at, verified_at
        FROM caller_verifications
        WHERE token = ${token}
    `);
    const row = rows[0];
    if (!row) return { status: 'not_found' };
    if (row.verified_at) return { status: 'verified' };
    if (Date.now() > row.expires_at.getTime()) return { status: 'expired' };

    await promoteOrMergeByPhoneHash(row.phone_hash);
    await getSql()`
        UPDATE caller_verifications
            SET verified_at = now()
        WHERE token = ${token} AND verified_at IS NULL
    `;
    return { status: 'verified' };
}

export async function confirmLatestCallerVerificationByPhone(
    phoneNumber: string,
): Promise<boolean> {
    const phoneHash = await blindIndex('users.phone', phoneNumber);
    const rows = parseRows(TokenRowSchema, await getSql()`
        SELECT token, phone_hash, unverified_uid, prompt_post_id, creator_handle, expires_at, verified_at
        FROM caller_verifications
        WHERE phone_hash = ${phoneHash}
          AND verified_at IS NULL
          AND expires_at > now()
        ORDER BY created_at DESC
        LIMIT 1
    `);
    const row = rows[0];
    if (!row) return false;

    await promoteOrMergeByPhoneHash(phoneHash);
    await getSql()`
        UPDATE caller_verifications
            SET verified_at = now()
        WHERE phone_hash = ${phoneHash} AND verified_at IS NULL
    `;
    return true;
}
