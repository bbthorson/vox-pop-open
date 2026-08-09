import type { HandleAvailability } from '@vox-pop/shared/types/settings';
import { ProfileViewSelfSchema, type ProfileViewSelf } from '@vox-pop/shared/types/views';
import { apiClient } from '@/lib/api-client';
import { unwrapEnvelope } from '@/lib/envelope';
import { toAvatarFilePart, validateAvatarPick, type AvatarPick, type ProfilePatch } from './profile-wire';

/**
 * Viewer-profile service — the four `/users/me` calls the settings screens make.
 *
 * All of them already exist on the BFF (`adapters/inbound/rest/users-me.ts`,
 * `users-avatar.ts`); nothing here needed a new route.
 *
 * **Not cached in SQLite**, for the same reason prompts aren't (`prompt-wire.ts`):
 * a profile is not something you edit on a train, and a local table would need a
 * migration plus a reconciliation in `sync/engine.ts` to earn its keep. React
 * Query's in-memory cache covers backgrounding the app.
 */

/**
 * The viewer's own profile, or `null` when they are signed in but not onboarded.
 *
 * A missing profile is a **200 with a null body** by design (see the route's
 * header comment) — modelling it as an error would make a routine flow look
 * like a fault — so the null is passed through rather than thrown on.
 */
export async function fetchProfile(): Promise<ProfileViewSelf | null> {
    const data = await apiClient.getData<unknown>('/users/me');
    if (data == null) return null;
    return ProfileViewSelfSchema.parse(data);
}

/**
 * Is `candidate` free?
 *
 * The endpoint answers `{ available, reason?, owned? }` and reports the
 * viewer's *own* handle as `available: true, owned: true`, so the two-state
 * projection is lossless for this screen's purposes: re-saving your own handle
 * must not read as "taken".
 *
 * A failed check resolves to `idle` rather than rejecting — an availability
 * hint is advisory, and a red error under the field because the network
 * blinked would be worse than saying nothing. The server rejects a genuinely
 * taken handle on save regardless.
 */
export async function checkHandleAvailability(candidate: string): Promise<HandleAvailability> {
    try {
        const data = await apiClient.getData<{ available: boolean }>(
            `/users/me/handle/available?candidate=${encodeURIComponent(candidate)}`,
        );
        return data.available ? 'available' : 'taken';
    } catch {
        return 'idle';
    }
}

/**
 * Upload a picked image and return its stored public URL.
 *
 * The URL is only *returned*, never persisted here — the caller passes it back
 * on `PATCH /users/me` with the rest of the edit, so a form the user abandons
 * doesn't half-apply. That contract is the endpoint's, not this client's.
 */
export async function uploadAvatar(pick: AvatarPick): Promise<string> {
    const check = validateAvatarPick(pick);
    if (!check.ok) throw new Error(check.message);

    const form = new FormData();
    // React Native's FormData streams the file from `uri`; the DOM's insists on
    // a Blob, which is why the type assertion is needed to satisfy lib.dom.
    form.append('file', toAvatarFilePart(pick) as unknown as Blob);

    // `postMultipart` returns the raw envelope (unlike the `*Data` verbs), so
    // unwrap it here.
    const body = await apiClient.postMultipart<unknown>('/users/me/avatar', form);
    const data = unwrapEnvelope<{ avatarUrl?: string }>(body);
    if (!data?.avatarUrl) throw new Error('Avatar upload failed.');
    return data.avatarUrl;
}

/**
 * Save the published profile fields.
 *
 * The route answers `data: null` — it is a write, not a read — so there is
 * nothing to return and the caller refetches. A handle already held by someone
 * else comes back as a 409, which `apiClient` surfaces as an `ApiError`
 * carrying the server's own message.
 */
export async function saveProfile(patch: ProfilePatch): Promise<void> {
    await apiClient.patchData<null>('/users/me', patch);
}
