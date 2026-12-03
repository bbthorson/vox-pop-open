import AsyncStorage from '@react-native-async-storage/async-storage';
import { z } from 'zod';
import { API_URL } from '@/config/app';

/**
 * The device's session: the Vox Pop session JWT it presents on every request,
 * the rotating refresh token that renews it, and the minimum identity the UI
 * needs before any network call resolves.
 *
 * ## What this replaced
 *
 * A native auth SDK (identity phase 4). That put a third-party issuer on the
 * hot path — a revocation round trip on *every* authenticated request — and it
 * made every module that transitively imported `apiClient` untestable, because
 * vitest here runs with no React Native transform (hence the `*-wire.ts`
 * splits). A token read from this module is a plain async function with no
 * native dependency at all.
 *
 * ## Then the opaque `vps_` token, and now the JWT (collapse phase 3c)
 *
 * `docs/mobile-identity-cutover.md` § 2 argued the app should carry `vps_` and
 * **not** the session JWT. That argument was right at the time and its three
 * objections were real, so they are answered here rather than waved past:
 *
 * 1. *"The JWT's one advantage is offline verification, which nothing on a
 *    handset does."* Still true. The JWT is not carried for its own benefit — it
 *    is carried so that "am I signed in?" has one answer across every Vox Pop
 *    client, which is the whole of `specs/auth-credential-collapse.md`.
 * 2. *"15 minutes plus a 5-day family means a phone unused over a long weekend
 *    comes back dead."* Answered at the source: mobile logins ask for
 *    `client: 'native'`, so the refresh family lives **30 days idle** — the same
 *    number `vps_` gave. See `NATIVE_REFRESH_TOKEN_TTL_SECONDS`.
 * 3. *"Renewal has no home; we would be writing a concurrency-safe refresh mutex
 *    by hand."* Correct, and that is exactly what {@link renewSession} below is.
 *    It is short because the hard part is knowing it must exist.
 *
 * What the app ends up with is strictly better than the token it replaced: the
 * credential presented on every request drops from a 30-day bearer to a
 * 15-minute one, and the 30 days moves to a rotating, revocable token that
 * authenticates nothing.
 *
 * ## Why AsyncStorage and not expo-secure-store
 *
 * Deliberate, and worth revisiting on its own. The auth SDK this replaced
 * persisted its refresh token in Android SharedPreferences — app-private storage
 * with no Keystore encryption — which is exactly what AsyncStorage is. So this is
 * **parity with what shipped**, not a regression, and it keeps the credential
 * migration free of a new native module and the prebuild + dev-client rebuild
 * that comes with one. Moving to `expo-secure-store` is a real improvement
 * (Keystore-backed, survives a rooted-device read) and should land as its own
 * change, where the native build can be verified in isolation.
 *
 * ## Why a schema on read
 *
 * Same reasoning as `HttpOtpAuthAdapter` in `packages/web-auth`, which solved
 * this problem first for the browser: the persisted blob is not trusted input.
 * A shape written by an older build (or a half-finished write) parses to a user
 * whose `uid` is `undefined`, and that `undefined` then travels as an identity
 * through every query key and cache read. A bad blob signs the user out instead.
 */

/**
 * One key holding one JSON envelope.
 *
 * Replaces the split `voxpop_session_token` / `voxpop_session_user` pair. Two
 * keys could already desync; adding an expiry and a refresh token as separate
 * keys would have made a partial write able to produce an access token with no
 * way to renew it — a session that dies in fifteen minutes and looks like a bug
 * in whatever screen happened to be open. One envelope makes the session atomic.
 *
 * Versioned because the shape changed. Nothing migrates: a `v1` blob held a
 * `vps_` bearer, which is a different credential — one the BFF stopped accepting
 * in collapse phase 4 — so the only correct reading of one is "sign in again".
 */
const SESSION_KEY = 'voxpop_session_v2';

/** The pre-collapse keys, swept on load. */
const LEGACY_KEYS = ['voxpop_session_token', 'voxpop_session_user'];

/**
 * Renew this long before the access token actually expires.
 *
 * Generous compared to the browser's 60 seconds, and deliberately so: a handset
 * request can sit behind a network handover, a radio wake-up, or a captive
 * portal, and none of those are unusual on the path this app runs. Renewing two
 * minutes early costs one extra rotation an hour at worst; renewing too late
 * costs a failed request on a screen the user is looking at.
 */
const RENEW_THRESHOLD_MS = 2 * 60 * 1000;

export const SessionUserSchema = z.object({
    uid: z.string().min(1),
    phoneNumber: z.string().nullable().optional(),
});
export type SessionUser = z.infer<typeof SessionUserSchema>;

const PersistedSessionSchema = z.object({
    accessToken: z.string().min(1),
    /** ISO 8601 — when `accessToken` stops being accepted. */
    accessExpiresAt: z.string().min(1),
    refreshToken: z.string().min(1),
    user: SessionUserSchema,
});

export interface Session {
    accessToken: string;
    accessExpiresAt: string;
    refreshToken: string;
    user: SessionUser;
}

type Listener = (session: Session | null) => void;

/**
 * In-memory mirror of what is on disk.
 *
 * `apiClient` reads the token on every request, and hitting AsyncStorage (a
 * bridged, asynchronous read) per call would put storage latency in front of
 * every fetch. The cache is authoritative once `loadSession()` has run; writes
 * update both halves.
 */
let cached: Session | null = null;
let loaded = false;
let loadingPromise: Promise<Session | null> | null = null;
let sessionGeneration = 0;
const listeners = new Set<Listener>();

/**
 * Called with the uid of every session about to become current, before any
 * subscriber or token reader can see it. `AuthContext` registers one that
 * empties the local database when the uid changes (`db/account-scope.ts`).
 *
 * Registered rather than imported so this module stays free of op-sqlite and
 * testable with AsyncStorage alone. A throw fails the sign-in: showing the
 * previous account's data is worse than a failed sign-in.
 */
type AccountChangeHandler = (uid: string) => void;
let accountChangeHandler: AccountChangeHandler | null = null;

export function setAccountChangeHandler(handler: AccountChangeHandler | null): void {
    accountChangeHandler = handler;
}

function emit(): void {
    for (const listener of listeners) listener(cached);
}

/** Milliseconds until the access token expires; negative once it has. */
function msUntilExpiry(session: Session): number {
    const at = Date.parse(session.accessExpiresAt);
    // NaN compares false against everything, so an unparseable expiry would
    // read as "not due for renewal" and the session would never renew. Treat it
    // as already expired — one renewal repairs it.
    return Number.isNaN(at) ? -1 : at - Date.now();
}

/**
 * Read the persisted session into memory. Idempotent, single-flighted, and the
 * only function here that touches disk on the read path.
 */
export async function loadSession(): Promise<Session | null> {
    if (loaded) return cached;
    if (loadingPromise) return loadingPromise;

    const genAtStart = sessionGeneration;
    loadingPromise = (async () => {
        try {
            // Sweep the pre-collapse keys regardless of what we find. They hold a
            // credential this app can no longer present.
            void AsyncStorage.multiRemove(LEGACY_KEYS).catch(() => {});

            const raw = await AsyncStorage.getItem(SESSION_KEY);
            // If saveSession() or clearSession() landed while reading disk, do
            // not clobber the newer in-memory state.
            if (sessionGeneration !== genAtStart) return cached;

            if (raw) {
                const parsed = PersistedSessionSchema.safeParse(JSON.parse(raw));
                if (parsed.success) {
                    accountChangeHandler?.(parsed.data.user.uid);
                    cached = parsed.data;
                } else {
                    // A half-written or older-shaped blob. Signing the user out
                    // beats hydrating an identity whose `uid` is `undefined`.
                    await clearSession();
                }
            }
        } catch {
            // Unparseable JSON, or storage unavailable. Start signed out rather
            // than throwing out of app startup.
            if (sessionGeneration === genAtStart) cached = null;
        } finally {
            loadingPromise = null;
        }

        if (sessionGeneration === genAtStart) {
            loaded = true;
            emit();
        }
        return cached;
    })();

    return loadingPromise;
}

/** Persist a session and notify subscribers. Called at the end of sign-in. */
export async function saveSession(session: Session): Promise<void> {
    sessionGeneration += 1;
    accountChangeHandler?.(session.user.uid);
    cached = session;
    loaded = true;
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify(session));
    emit();
}

/**
 * Update the local user without touching the tokens.
 *
 * Exists for exactly one caller: linking a phone number, which changes an
 * identity field the server will not hand back on any read this app makes.
 * A no-op when signed out.
 */
export async function updateSessionUser(patch: Partial<SessionUser>): Promise<void> {
    if (!cached) return;
    cached = { ...cached, user: { ...cached.user, ...patch } };
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify(cached));
    emit();
}

/**
 * Drop the session locally.
 *
 * Deliberately does NOT call the server: revocation is `AuthContext`'s job on
 * sign-out, and this is also the path a dead refresh family takes — where the
 * session is already gone server-side and a revoke call would just be a second
 * rejection.
 */
export async function clearSession(): Promise<void> {
    sessionGeneration += 1;
    cached = null;
    loaded = true;
    await AsyncStorage.removeItem(SESSION_KEY);
    emit();
}

/**
 * The in-flight renewal, shared by every caller that wants one.
 *
 * ## Why this is mandatory and not an optimisation
 *
 * This app is the racing client `docs/mobile-identity-cutover.md` § 2 warned
 * about. On resume from background an outbox flush, a sync pull, a React Query
 * refetch and a push-token sync can all fire at once, from a device that may
 * have just changed networks — and every one of them asks for a bearer. If each
 * independently spent the refresh token, the BFF would see concurrent
 * redemptions of the same token, which rotation-with-reuse-detection reads as
 * **theft** and answers by revoking the whole family. The naive version does not
 * waste calls; it silently signs the user out at the exact moment the app is
 * doing the most work.
 *
 * Sharing one promise means the BFF sees one redemption per resume. The 30-second
 * grace window in the BFF's `refresh-tokens.ts` is the backstop for what still
 * races (a second process, or a caller that read the slot a microtask before it
 * was set) — it is what makes a miss survivable, not a reason to skip this.
 *
 * The slot is cleared in a `finally`, so a failed renewal cannot wedge every
 * later call against a permanently-rejected promise.
 */
let renewal: Promise<boolean> | null = null;

const RenewResponseSchema = z.object({
    data: z.object({
        accessToken: z.string().min(1),
        accessExpiresAt: z.string().min(1),
        refreshToken: z.string().min(1),
    }),
});

/**
 * Spend the refresh token for a fresh pair. Resolves true when the session was
 * renewed, false when it was not (for any reason).
 *
 * Exported for tests and for an explicit resume-time warm-up; ordinary callers
 * get it for free through {@link getSessionToken}.
 */
export function renewSession(): Promise<boolean> {
    if (renewal) return renewal;

    renewal = (async () => {
        const current = cached;
        if (!current) return false;
        const genAtStart = sessionGeneration;
        const uidAtStart = current.user.uid;

        try {
            const res = await fetch(`${API_URL}/api/v1/auth/session/refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                // The refresh token is presented in the body, never as a bearer:
                // it is not an API credential and the one endpoint that accepts
                // it is this one.
                body: JSON.stringify({ refreshToken: current.refreshToken }),
            });

            if (res.status === 401) {
                // Only clear if the same session is still active — a sign-in as
                // a different user may have landed while this refresh was in flight.
                if (sessionGeneration === genAtStart && cached?.user.uid === uidAtStart) {
                    await clearSession();
                }
                return false;
            }
            if (!res.ok) return false;

            const parsed = RenewResponseSchema.safeParse(await res.json().catch(() => null));
            if (!parsed.success) return false;

            // Re-read `cached` and generation rather than closing over `current`:
            // a sign-out or account switch can land while this request is in flight,
            // and writing the renewed tokens back would corrupt the new account.
            if (sessionGeneration !== genAtStart || !cached || cached.user.uid !== uidAtStart) {
                return false;
            }

            await saveSession({
                accessToken: parsed.data.data.accessToken,
                accessExpiresAt: parsed.data.data.accessExpiresAt,
                refreshToken: parsed.data.data.refreshToken,
                user: cached.user,
            });
            return true;
        } catch {
            // Offline, DNS, TLS, timeout. Deliberately NOT a sign-out: the
            // session is probably fine and the next call can retry. This is the
            // common case on a handset and must not cost the user their session.
            return false;
        } finally {
            renewal = null;
        }
    })();

    return renewal;
}

/**
 * The bearer token for the next request, or null when signed out.
 *
 * Reads the cache, falling back to a disk load on a cold start so the first
 * request after launch cannot race `AuthProvider`'s effect and go out anonymous.
 *
 * Renews **proactively** when the token is inside {@link RENEW_THRESHOLD_MS} of
 * expiry, rather than reacting to a 401. On a phone the reactive version is
 * markedly worse: the request that discovers the expiry may be an outbox flush
 * carrying a recording the user believes is sent, and failing it to learn
 * something the client could have known from the token's own `exp` is a bad
 * trade for a round trip.
 */
export async function getSessionToken(): Promise<string | null> {
    if (!loaded) await loadSession();
    if (!cached) return null;

    if (msUntilExpiry(cached) > RENEW_THRESHOLD_MS) return cached.accessToken;

    await renewSession();
    // Re-read: `renewSession` either replaced the session, cleared it (dead
    // family), or left it alone (transient failure). In the last case the old
    // token is still the best thing available and the call may well succeed.
    return cached?.accessToken ?? null;
}

/** Current session without touching disk. Null before `loadSession()` has run. */
export function peekSession(): Session | null {
    return cached;
}

/** The refresh token, for sign-out's revoke call. Null when signed out. */
export function peekRefreshToken(): string | null {
    return cached?.refreshToken ?? null;
}

/** Subscribe to session changes. Returns an unsubscribe function. */
export function subscribeToSession(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** Test seam — drops the in-memory cache so a test can start from a clean slate. */
export function resetSessionCacheForTests(): void {
    cached = null;
    loaded = false;
    loadingPromise = null;
    sessionGeneration = 0;
    renewal = null;
    listeners.clear();
    accountChangeHandler = null;
}
