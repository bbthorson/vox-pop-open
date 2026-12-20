import { z } from 'zod';
import { AVATAR_MIME_TYPES, PROFILE_LIMITS } from 'shared/types/settings';
import type { AvatarStore } from './ports/avatar-store.js';

/**
 * Prefill a new account from the profile the person already has on the network.
 *
 * The atproto product guidelines' "Start with a full room": reuse existing
 * profile information, then let people customize it. Before this, a new account
 * got a display name cut from its handle (`brad.bsky.social` → "brad") and no
 * avatar, though nearly everyone signing in already has both.
 *
 * ## Where the profile comes from
 *
 * The Bluesky AppView's `app.bsky.actor.getProfile`. The profile record is
 * Bluesky's own lexicon (`app.bsky.actor.profile`), the AppView indexes every
 * PDS on the relay, and it serves the avatar as a ready-made CDN image rather
 * than a raw blob. An account the AppView has never seen simply has nothing to
 * import, which is the same as having no profile.
 *
 * ## What it takes, and what it leaves
 *
 * Each field is taken only if it fits Vox Pop's limit (`PROFILE_LIMITS`). A bio
 * cut off mid-sentence reads worse than no bio, so an over-long one is left for
 * the person to write. The avatar is copied into Vox Pop's own avatar store
 * rather than hot-linked: the CDN URL names the image's CID, so it stops
 * resolving once the person changes or deletes that avatar on Bluesky, while an
 * uploaded avatar's URL never does.
 *
 * Everything here is best-effort: it returns what it could get, and the caller
 * never fails a sign-in over it.
 */

const APPVIEW = 'https://public.api.bsky.app';
const TIMEOUT_MS = 5_000;
/** The only host an imported avatar may come from: the URL is the AppView's answer, not the person's. */
const AVATAR_HOST = 'cdn.bsky.app';

const ProfileSchema = z.object({
    did: z.string(),
    displayName: z.string().optional(),
    description: z.string().optional(),
    avatar: z.string().optional(),
});

/** What can be written to the new profile: every field optional. */
export interface ImportedProfile {
    displayName?: string;
    bio?: string;
    avatarUrl?: string;
}

/** Trimmed, and only if non-empty and within `max` (the same `.length` the profile form's Zod checks). */
function fitting(value: string | undefined, max: number): string | undefined {
    const trimmed = value?.trim();
    return trimmed && trimmed.length <= max ? trimmed : undefined;
}

async function fetchProfile(did: string, fetchImpl: typeof fetch): Promise<z.infer<typeof ProfileSchema> | null> {
    const res = await fetchImpl(`${APPVIEW}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const parsed = ProfileSchema.safeParse(await res.json());
    // The AppView answers for the DID asked about; anything else is not this person.
    return parsed.success && parsed.data.did === did ? parsed.data : null;
}

/** MIME type → extension, for the types the avatar endpoint itself accepts. */
const EXTENSIONS: Record<(typeof AVATAR_MIME_TYPES)[number], string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
};

function isAvatarMime(value: string): value is (typeof AVATAR_MIME_TYPES)[number] {
    return (AVATAR_MIME_TYPES as readonly string[]).includes(value);
}

/**
 * Copy the avatar into the store under the same key shape `users-avatar.ts`
 * uses, and return its public URL. `null` for anything that isn't a small image
 * from the Bluesky CDN.
 */
async function copyAvatar(
    uid: string,
    source: string,
    store: AvatarStore,
    fetchImpl: typeof fetch,
): Promise<string | null> {
    let url: URL;
    try {
        url = new URL(source);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' || url.hostname !== AVATAR_HOST) return null;

    const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    const mime = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!isAvatarMime(mime)) return null;
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (declared > PROFILE_LIMITS.avatarMaxBytes) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > PROFILE_LIMITS.avatarMaxBytes) return null;

    const key = `avatars/${uid}_${Date.now()}.${EXTENSIONS[mime]}`;
    await store.save(key, bytes, mime);
    return store.publicUrl(key);
}

/**
 * The profile fields to prefill for `uid` from `did`'s network profile. Never
 * throws: a failed lookup or copy just leaves that field out.
 */
export async function importAtprotoProfile(
    uid: string,
    did: string,
    deps: { avatarStore: AvatarStore; fetch?: typeof fetch },
): Promise<ImportedProfile> {
    const fetchImpl = deps.fetch ?? fetch;
    let profile: z.infer<typeof ProfileSchema> | null;
    try {
        profile = await fetchProfile(did, fetchImpl);
    } catch {
        return {};
    }
    if (!profile) return {};

    const imported: ImportedProfile = {};
    const displayName = fitting(profile.displayName, PROFILE_LIMITS.displayNameMaxLength);
    if (displayName) imported.displayName = displayName;
    const bio = fitting(profile.description, PROFILE_LIMITS.bioMaxLength);
    if (bio) imported.bio = bio;
    if (profile.avatar) {
        try {
            const avatarUrl = await copyAvatar(uid, profile.avatar, deps.avatarStore, fetchImpl);
            if (avatarUrl) imported.avatarUrl = avatarUrl;
        } catch {
            // A failed copy leaves the default avatar; the person can upload one.
        }
    }
    return imported;
}
