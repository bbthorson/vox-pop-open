import AsyncStorage from '@react-native-async-storage/async-storage';
import { z } from 'zod';

/**
 * The device's session: the opaque `vps_` bearer the BFF issued, plus the
 * minimum identity the UI needs before any network call resolves.
 *
 * ## What this replaced
 *
 * `@react-native-firebase/auth`. Until identity phase 4 the app signed in with a
 * Firebase custom token and every request read `auth().currentUser.getIdToken()`.
 * That made Firebase Auth an issuer on the hot path — the BFF verified those ID
 * tokens with `checkRevoked`, which costs a round trip to the Firebase Auth
 * backend on *every* authenticated request — and it made every module that
 * transitively imported `apiClient` untestable, because vitest here runs with no
 * React Native transform (hence the `*-wire.ts` splits). A token read from this
 * module is a plain async function with no native dependency at all.
 *
 * See `docs/mobile-identity-cutover.md` for why `vps_` and not the signed
 * session JWT: the JWT exists to be verified offline by apps/web's RSC gate, and
 * nothing on a handset verifies anything offline.
 *
 * ## Why AsyncStorage and not expo-secure-store
 *
 * Deliberate, and worth revisiting on its own. `@react-native-firebase/auth`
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

const TOKEN_KEY = 'voxpop_session_token';
const USER_KEY = 'voxpop_session_user';

/**
 * The signed-in user as the app knows it locally.
 *
 * Deliberately tiny. Everything else about the account comes from
 * `GET /users/me` through React Query, which is authoritative and refreshes;
 * duplicating profile fields here would create a second, staler copy that
 * screens would have to choose between.
 *
 * `phoneNumber` is here because it is the one field with no other client-side
 * source: `GET /users/me` returns the PII-stripped `ProfileView`, so the number
 * is known only from the link flow that set it (`POST /auth/otp/link` answers
 * with it). Same trade the web adapter makes.
 */
export const SessionUserSchema = z.object({
    uid: z.string().min(1),
    phoneNumber: z.string().nullable().optional(),
});
export type SessionUser = z.infer<typeof SessionUserSchema>;

export interface Session {
    token: string;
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
const listeners = new Set<Listener>();

function emit(): void {
    for (const listener of listeners) listener(cached);
}

/**
 * Read the persisted session into memory. Idempotent, and the only function
 * here that touches disk on the read path.
 *
 * A partially-present pair (token but no user, or vice versa) is treated as no
 * session at all and cleared: half a session authenticates requests while the UI
 * believes nobody is signed in, which is the failure mode nothing announces.
 */
export async function loadSession(): Promise<Session | null> {
    if (loaded) return cached;

    try {
        const [token, rawUser] = await Promise.all([
            AsyncStorage.getItem(TOKEN_KEY),
            AsyncStorage.getItem(USER_KEY),
        ]);

        if (token && rawUser) {
            const parsed = SessionUserSchema.safeParse(JSON.parse(rawUser));
            if (parsed.success) {
                cached = { token, user: parsed.data };
            } else {
                await clearSession();
            }
        } else if (token || rawUser) {
            await clearSession();
        }
    } catch {
        // Unparseable JSON, or storage unavailable. Start signed out rather
        // than throwing out of app startup.
        cached = null;
    }

    loaded = true;
    emit();
    return cached;
}

/** Persist a session and notify subscribers. Called at the end of sign-in. */
export async function saveSession(session: Session): Promise<void> {
    cached = session;
    loaded = true;
    await AsyncStorage.multiSet([
        [TOKEN_KEY, session.token],
        [USER_KEY, JSON.stringify(session.user)],
    ]);
    emit();
}

/**
 * Update the local user without touching the token.
 *
 * Exists for exactly one caller: linking a phone number, which changes an
 * identity field the server will not hand back on any read this app makes.
 * A no-op when signed out.
 */
export async function updateSessionUser(patch: Partial<SessionUser>): Promise<void> {
    if (!cached) return;
    const user = { ...cached.user, ...patch };
    cached = { ...cached, user };
    await AsyncStorage.setItem(USER_KEY, JSON.stringify(user));
    emit();
}

/**
 * Drop the session locally.
 *
 * Deliberately does NOT call the server: revocation is `AuthContext`'s job on
 * sign-out, and this is also the path a 401 takes — where the session is already
 * gone server-side and a revoke call would just be a second 401.
 */
export async function clearSession(): Promise<void> {
    cached = null;
    loaded = true;
    await AsyncStorage.multiRemove([TOKEN_KEY, USER_KEY]);
    emit();
}

/**
 * The bearer token for the next request, or null when signed out.
 *
 * Reads the cache, falling back to a disk load on a cold start so the first
 * request after launch cannot race `AuthProvider`'s effect and go out anonymous.
 */
export async function getSessionToken(): Promise<string | null> {
    if (!loaded) await loadSession();
    return cached?.token ?? null;
}

/** Current session without touching disk. Null before `loadSession()` has run. */
export function peekSession(): Session | null {
    return cached;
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
    listeners.clear();
}
