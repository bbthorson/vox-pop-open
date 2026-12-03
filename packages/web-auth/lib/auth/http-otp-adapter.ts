/**
 * HttpOtpAuthAdapter — lightweight AuthPort adapter using HTTP REST endpoints.
 *
 * Implements AuthPort without importing the Firebase Web SDK (~200kB saving).
 * Communicates directly with the Vox Pop BFF (/api/v1/auth/otp/send and /verify).
 *
 * Bot mitigation is the BFF's job here: per-IP and per-phone-number rate limits
 * plus an optional Cloudflare Turnstile check, all server-side. There is no
 * reCAPTCHA challenge on any surface any more — the port dropped
 * `getRecaptchaVerifier()` when Firebase phone auth was removed from apps/web
 * and apps/mobile.
 *
 * ## The credential this holds (collapse phase 3)
 *
 * A **responder**-audience session JWT, not the opaque `vps_` bearer it used to
 * hold. Still `localStorage`, still "401 means sign in again" — see
 * `specs/auth-credential-collapse.md` § 3.2, which decided storage does not
 * move. What changes is the *lifetime*, and that is the whole of the work here:
 *
 * | | old `vps_` | responder JWT |
 * | :-- | :-- | :-- |
 * | TTL | 30 days | 12 hours |
 * | Expiry known to the client | no | yes, `expiresAt` |
 * | Renewal | none | none — by design (§ 3.1) |
 *
 * The responder tier deliberately has **no refresh token**: a listener answers
 * a prompt in a sitting, not across a month, so the session only has to cover
 * the sitting. That is why this adapter has no renewal path and does not need
 * one — the piece that makes apps/public the smallest of phase 3's three
 * client moves.
 *
 * Because the client can now *see* the expiry, it is obliged to act on it. An
 * expired token is treated as signed-out at both boundaries (boot and
 * `getToken`) rather than presented and 401'd. `vps_` had no such obligation
 * and no way to meet one; the failure mode it left open — a stale session that
 * looks live until the user has already recorded a reply — is the one thing
 * this adapter has to get right.
 */

import { z } from 'zod';
import { api, ApiError } from '@vox-pop/bff-client/client';
import {
    ok,
    err,
    AuthStateSchema,
    type AuthPort,
    type AuthState,
    type AuthError,
    type SignInOptions,
    type SignInResult,
    type ConfirmSignInOptions,
    type Result,
} from '../../ports/auth-port';
import { classifyOtpError } from './otp-error-classification';
import type { SendOtpResponse, VerifyOtpResponse } from '@vox-pop/shared';

const SIGNED_OUT: AuthState = { status: 'signed-out' };

/**
 * One key holding one JSON envelope, replacing the split
 * `voxpop_http_session_token` / `voxpop_http_session_user` pair.
 *
 * Two keys could desync — a partial write, or a user clearing one in devtools —
 * and the constructor had to hold "both present" as an invariant it could only
 * check, never enforce. Adding `expiresAt` as a *third* independent key would
 * have made that worse in the direction that matters most, since a token
 * without its expiry is exactly the stale-but-looks-live state this move exists
 * to remove. One envelope makes the session atomic to read and write.
 *
 * The name is versioned (`_v2`) because the value's shape changed. Nothing
 * migrates: a `v1` session held a `vps_` token, which is a different credential
 * that this adapter can no longer present, so the only correct reading of one
 * is "sign in again". Consistent with § 3.5 — no backward compatibility.
 */
const STORAGE_KEY_SESSION = 'voxpop_responder_session_v2';

/** The pre-collapse keys, swept on boot. See `clearLegacyKeys`. */
const LEGACY_STORAGE_KEYS = ['voxpop_http_session_token', 'voxpop_http_session_user'] as const;

/**
 * Treat a token as expired this long before it actually is.
 *
 * A token with two seconds left passes an `expiresAt > now` check and then
 * fails verification at the BFF, because the request still has to be built,
 * sent and routed. The skew turns that race into a clean "sign in again" before
 * the user records anything. Small on purpose: this is covering flight time,
 * not clock drift, and the responder TTL is 12 hours — nothing here is
 * load-bearing enough to justify spending more of it.
 */
const EXPIRY_SKEW_MS = 30_000;

/** The signed-in half of `AuthState`, i.e. what the port calls a "user". */
type PortUser = Extract<AuthState, { status: 'signed-in' }>['user'];

/**
 * The envelope under {@link STORAGE_KEY_SESSION} — everything except the user.
 *
 * `user` is left `unknown` here and validated separately through the port's own
 * `AuthStateSchema`, rather than being restated as a second shape that could
 * drift from it. That drift is not hypothetical: restating the user shape is
 * how this adapter previously came to persist the BFF's `{ id }` profile where
 * consumers read `{ uid }`, and every one of them got `undefined` for an
 * identity while the UI showed a signed-in phone number.
 */
const PersistedEnvelopeSchema = z.object({
    accessToken: z.string().min(1),
    /** ISO 8601, straight from the BFF's `accessExpiresAt`. */
    expiresAt: z.string().min(1),
    user: z.unknown(),
});

/** Validate a persisted blob into a signed-in state, or `null` if it is junk. */
function readPersistedUser(user: unknown): PortUser | null {
    const parsed = AuthStateSchema.safeParse({ status: 'signed-in', user });
    return parsed.success && parsed.data.status === 'signed-in' ? parsed.data.user : null;
}

/** True once `expiresAtMs` is within {@link EXPIRY_SKEW_MS} of now, or past. */
function isExpired(expiresAtMs: number): boolean {
    return Date.now() + EXPIRY_SKEW_MS >= expiresAtMs;
}

/**
 * Map the BFF's self-profile onto the port's canonical user shape.
 *
 * The BFF names the id field `id`; the port names it `uid`. Storing the profile
 * verbatim (as this adapter used to) left `user.uid === undefined` everywhere
 * downstream — `PublicPrompt`'s `AuthProvider`, `ReplyDot`'s live
 * `authService.currentUser`, the reply storage path. Nothing threw, because the
 * old code cast its way past the type error; it just carried `undefined` around
 * as an identity.
 */
function toPortUser(profile: VerifyOtpResponse['user']): PortUser {
    return {
        uid: profile.id,
        phoneNumber: profile.phoneNumber ?? null,
        ...(profile.bluesky ? { atprotoHandle: profile.bluesky.handle } : {}),
    };
}

export class HttpOtpAuthAdapter implements AuthPort {
    private state: AuthState = SIGNED_OUT;
    private accessToken: string | null = null;
    /** Epoch ms. Meaningless unless `accessToken` is set. */
    private expiresAtMs = 0;
    private listeners = new Set<(state: AuthState) => void>();

    constructor() {
        if (typeof window === 'undefined') return;

        // Sweep the pre-collapse keys regardless of what we find below. They
        // hold a credential this adapter can no longer present, so leaving them
        // is litter at best and a confusing ghost session at worst.
        this.clearLegacyKeys();

        try {
            const raw = localStorage.getItem(STORAGE_KEY_SESSION);
            if (!raw) return;

            // Validate rather than trust: `localStorage` is user-writable, and
            // a blob whose `user` fails the port's shape used to be hydrated
            // verbatim — poisoning every consumer with a `uid` of `undefined`
            // while looking signed in. A bad blob signs the user out instead.
            const parsed = PersistedEnvelopeSchema.safeParse(JSON.parse(raw));
            if (!parsed.success) {
                this.clearPersistedSession();
                return;
            }

            const user = readPersistedUser(parsed.data.user);
            if (!user) {
                this.clearPersistedSession();
                return;
            }

            const expiresAtMs = Date.parse(parsed.data.expiresAt);
            // `Date.parse` answers NaN for an unparseable string, and every
            // comparison against NaN is false — so an unchecked NaN would read
            // as "not expired" and restore a session with no known expiry.
            // That is precisely the `vps_` failure mode being retired here, so
            // it is checked explicitly rather than left to comparison order.
            if (Number.isNaN(expiresAtMs) || isExpired(expiresAtMs)) {
                this.clearPersistedSession();
                return;
            }

            this.accessToken = parsed.data.accessToken;
            this.expiresAtMs = expiresAtMs;
            this.state = { status: 'signed-in', user };
        } catch {
            // Unparseable JSON / storage disabled — start signed out.
            this.clearPersistedSession();
        }
    }

    private clearLegacyKeys() {
        try {
            for (const key of LEGACY_STORAGE_KEYS) localStorage.removeItem(key);
        } catch {
            // ignore
        }
    }

    private clearPersistedSession() {
        if (typeof window === 'undefined') return;
        try {
            localStorage.removeItem(STORAGE_KEY_SESSION);
        } catch {
            // ignore
        }
    }

    /**
     * Drop the session in memory and on disk, and tell subscribers.
     *
     * Shared by `signOut` and by expiry detection in `getToken`, so an expired
     * session takes exactly the same path as a deliberate sign-out. The
     * alternative — clearing the token but leaving `state` signed-in — would
     * leave the UI showing a phone number for a session that can no longer
     * authenticate anything, which is the stale-but-looks-live state this whole
     * change exists to remove.
     */
    private endSession() {
        this.accessToken = null;
        this.expiresAtMs = 0;
        this.clearPersistedSession();
        this.setState(SIGNED_OUT);
    }

    private setState(nextState: AuthState) {
        this.state = nextState;
        this.listeners.forEach((cb) => cb(this.state));
    }

    subscribe(callback: (state: AuthState) => void): () => void {
        this.listeners.add(callback);
        callback(this.state);
        return () => {
            this.listeners.delete(callback);
        };
    }

    getState(): AuthState {
        return this.state;
    }

    async whenReady(): Promise<Result<AuthState, AuthError>> {
        return ok(this.state);
    }

    /**
     * Hand out the access token, unless it has expired.
     *
     * The expiry check lives here and not only in the constructor because a
     * public prompt page is a tab someone leaves open. Twelve hours is long
     * enough that the session can die *during* a visit, not just between
     * visits, and the boot-time check cannot see that. Without this an expired
     * token would be attached to a reply upload and 401 after the recording —
     * the most expensive possible moment to discover it.
     *
     * Expiry ends the session rather than merely withholding the token, so the
     * UI re-gates and the user re-verifies before recording instead of after.
     * There is nothing to renew: the responder tier has no refresh token by
     * design (§ 3.1).
     */
    async getToken(opts?: { forceRefresh?: boolean }): Promise<Result<string, AuthError>> {
        if (!this.accessToken) return err({ code: 'not-signed-in' });

        // Responder sessions have no refresh token. A forceRefresh request only
        // arrives after a 401 from the BFF — meaning the stored JWT was rejected
        // or revoked server-side. Clear it so the UI re-prompts instead of looping.
        if (opts?.forceRefresh || isExpired(this.expiresAtMs)) {
            this.endSession();
            return err({ code: 'not-signed-in' });
        }

        return ok(this.accessToken);
    }

    async signIn(opts: SignInOptions): Promise<Result<SignInResult, AuthError>> {
        if (opts.method !== 'phone-otp') {
            return err({ code: 'internal-error', cause: 'Only phone OTP is supported' });
        }

        try {
            const data = await api.postData<SendOtpResponse>('/auth/otp/send', {
                phoneNumber: opts.phoneNumber,
                captchaToken: opts.captchaToken,
            });

            // The BFF echoes the number back; it doubles as the handle
            // `confirmSignIn` posts to `/auth/otp/verify`.
            return ok({ method: 'phone-otp', confirmationId: data.phoneNumber });
        } catch (error) {
            return err(classifyOtpError(error, 'phone'));
        }
    }

    async confirmSignIn(opts: ConfirmSignInOptions): Promise<Result<void, AuthError>> {
        try {
            const data = await api.postData<VerifyOtpResponse>('/auth/otp/verify', {
                phoneNumber: opts.confirmationId,
                code: opts.code,
            });

            return this.adoptVerifiedSession(data);
        } catch (error) {
            return err(classifyOtpError(error, 'code'));
        }
    }

    /**
     * Take on a responder session the BFF just issued, from either door: the
     * SMS code (`/auth/otp/verify`) or AT Protocol (`/auth/atproto/responder`).
     * Both answer the same shape, so they share one place that stores it.
     */
    private adoptVerifiedSession(data: VerifyOtpResponse): Result<void, AuthError> {
        const user = toPortUser(data.user);

        // `accessToken` is the only credential in this response now.
        // Collapse phase 2 had the BFF return the opaque `vps_` bearer
        // alongside it as `sessionToken`; phase 3a made this adapter ignore
        // that field; phase 4 removed it from the wire.
        const expiresAtMs = Date.parse(data.accessExpiresAt);
        if (!data.accessToken || Number.isNaN(expiresAtMs)) {
            // Fail the sign-in rather than half-completing it. A session
            // whose expiry is unknown cannot be expired safely, and § 3.5
            // rules out falling back to a default lifetime to paper over a
            // malformed response.
            return err({
                code: 'internal-error',
                cause: 'Verify response carried no usable access token',
            });
        }

        this.accessToken = data.accessToken;
        this.expiresAtMs = expiresAtMs;

        if (typeof window !== 'undefined') {
            try {
                localStorage.setItem(
                    STORAGE_KEY_SESSION,
                    JSON.stringify({
                        accessToken: data.accessToken,
                        expiresAt: data.accessExpiresAt,
                        user,
                    }),
                );
            } catch {
                // ignore storage quota issues
            }
        }

        this.setState({ status: 'signed-in', user });
        return ok(undefined);
    }

    /**
     * Redeem the one-time code AT Protocol sign-in returned, with the verifier
     * this browser generated before leaving for the PDS. The AT Protocol
     * alternative to `confirmSignIn`, with the same result: a 12-hour responder
     * session and no refresh token.
     */
    async completeAtprotoSignIn(code: string, verifier: string): Promise<Result<void, AuthError>> {
        try {
            const data = await api.postData<VerifyOtpResponse>('/auth/atproto/responder', {
                code,
                verifier,
            });
            return this.adoptVerifiedSession(data);
        } catch (error) {
            if (error instanceof ApiError) {
                if (error.code === 'account_disabled' || error.code === 'ACCOUNT_DISABLED') {
                    return err({ code: 'account-unavailable', reason: 'disabled' });
                }
                if (error.code === 'account_deactivated') {
                    return err({ code: 'account-unavailable', reason: 'deactivated' });
                }
            }
            return err({
                code: 'internal-error',
                cause: error instanceof Error ? error.message : 'AT Protocol sign-in failed',
            });
        }
    }

    async linkPhone(): Promise<Result<{ confirmationId: string }, AuthError>> {
        return err({ code: 'internal-error', cause: 'Link phone not supported in public capture mode' });
    }

    async confirmLinkPhone(): Promise<Result<void, AuthError>> {
        return err({ code: 'internal-error', cause: 'Confirm link phone not supported in public capture mode' });
    }

    /**
     * Sign out locally. There is nothing server-side to revoke.
     *
     * This is a real, if small, regression against `vps_`, and it is the
     * accepted cost in § 3.4 rather than an oversight. The old token was a
     * stored record, so `POST /auth/otp/revoke` could kill it instantly; a JWT
     * is verified offline, so its TTL *is* its revocation window and a signed-
     * out responder's token stays technically valid for up to 12 more hours.
     * That route is gone as of phase 4 — with `vps_` deleted it could only
     * no-op — so there is now nothing anywhere that would end a responder
     * session server-side, which is the honest statement of the trade.
     *
     * What makes that acceptable here specifically: the token only ever existed
     * in this browser's `localStorage`, which this clears, and the responder
     * tier can do very little — reply to a prompt as an already-known phone
     * number. Note this is not a *new* gap so much as a differently-shaped one:
     * `revokeOtpSession` existed for a year without a single caller, so signing
     * out of apps/public has always been local-only in practice.
     */
    async signOut(): Promise<Result<void, AuthError>> {
        this.endSession();
        return ok(undefined);
    }
}

let instance: HttpOtpAuthAdapter | null = null;

export function getHttpOtpAdapter(): AuthPort {
    return getInstance();
}

function getInstance(): HttpOtpAuthAdapter {
    if (!instance) {
        instance = new HttpOtpAuthAdapter();
    }
    return instance;
}

/**
 * Finish AT Protocol sign-in on the shared adapter instance. A function rather
 * than a port method: AT Protocol is a door only the capture surface offers,
 * so `AuthPort` doesn't grow a method every other adapter would have to refuse.
 */
export function completeAtprotoSignIn(code: string, verifier: string): Promise<Result<void, AuthError>> {
    return getInstance().completeAtprotoSignIn(code, verifier);
}
