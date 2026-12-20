import {
    PROFILE_LIMITS,
    isAllowedAvatarType,
    type ProfileFormValues,
} from '@vox-pop/shared/types/settings';
import { atprotoName, type ProfileViewSelf } from '@vox-pop/shared/types/views';

/**
 * Profile projections — the pure half of the Public profile screen.
 *
 * **Imported, not mirrored.** `reply-wire.ts` and `prompt-wire.ts` re-declare
 * their wire shapes because those are BFF *composition* shapes
 * (`antiphony-post-view.ts`) with no home in `@vox-pop/shared`. A profile is the
 * opposite case: `GET /users/me` answers with `ProfileViewSelf` and
 * `PATCH /users/me` validates against `UpdateProfileRequestSchema`, both of
 * which are shared schemas — so re-deriving them here would be inventing a
 * third opinion about a contract that already has exactly one.
 *
 * Everything below is a projection between three shapes that are deliberately
 * not the same:
 *
 *   ProfileViewSelf  what the server hands back — nullable, partial
 *   ProfileFormValues what the form holds       — total, empty-string-for-absent
 *   ProfilePatch     what the form submits      — only the published fields
 *
 * Pure by construction: no `react-native`, no `expo-*`, no `apiClient`. That is
 * what lets vitest reach it (vitest.config.ts § Scope).
 */

/**
 * Server shape → form state.
 *
 * Every `null | undefined` collapses to `''`/`[]`/`false`, because a React
 * Native `TextInput` given `undefined` becomes *uncontrolled* — it keeps
 * whatever the user typed and stops tracking state, which reads as a field that
 * randomly refuses to clear. Web's `defaultValues` block does the same
 * `|| ''` dance for the same reason.
 */
export function toProfileFormValues(profile: ProfileViewSelf): ProfileFormValues {
    return {
        // An account with an atproto handle goes by it and has no Vox Pop
        // handle to edit (specs/future/replier-atproto-identity.md § 7), so the
        // field is left out; the screen shows the atproto handle instead.
        handle: atprotoName(profile) ? undefined : profile.handle || '',
        displayName: profile.displayName || '',
        bio: profile.bio || '',
        website: profile.website || '',
        links: (profile.links || []).map((link) => ({ label: link.label, url: link.url })),
    };
}

/** The `PATCH /users/me` body this screen sends. Mirrors apps/web's `onSubmit`. */
export interface ProfilePatch {
    /** Absent for an account that goes by its atproto handle. */
    handle?: string;
    displayName: string;
    bio: string;
    website: string;
    links: Array<{ label: string; url: string }>;
    /** Only present when a new avatar was uploaded in this submit. */
    avatarUrl?: string;
}

/**
 * Form state → patch body.
 *
 * `avatarUrl` is **omitted** rather than sent as null when no new image was
 * picked: the field is `.nullable()` on `UpdateProfileRequestSchema`, so an
 * explicit null would clear the existing avatar on every save that didn't
 * change it.
 */
export function buildProfilePatch(
    values: ProfileFormValues,
    avatarUrl?: string | null,
): ProfilePatch {
    return {
        ...(values.handle !== undefined ? { handle: values.handle } : {}),
        displayName: values.displayName,
        bio: values.bio,
        website: values.website || '',
        links: values.links,
        ...(avatarUrl ? { avatarUrl } : {}),
    };
}

/**
 * The subset of `expo-image-picker`'s `ImagePickerAsset` this app cares about.
 *
 * Declared structurally so the module stays importable by vitest — `expo-*`
 * packages need a React Native transform this suite does not have. The picker's
 * asset satisfies it by shape.
 */
export interface AvatarPick {
    uri: string;
    mimeType?: string | null;
    fileName?: string | null;
    fileSize?: number | null;
}

type AvatarCheck = { ok: true } | { ok: false; message: string };

/**
 * Gate a picked image before spending the upload.
 *
 * Both rules mirror the BFF's `users-avatar.ts` — 5MB and a closed MIME list —
 * via `@vox-pop/shared`, so a rejection here is one the server would have
 * issued anyway, just without the round-trip. The size check is skipped when the
 * picker reports no `fileSize` (it can, for some providers): guessing would mean
 * blocking a legal upload, and the server enforces the ceiling regardless.
 */
export function validateAvatarPick(pick: AvatarPick): AvatarCheck {
    if (!isAllowedAvatarType(pick.mimeType)) {
        return { ok: false, message: 'Unsupported image type. Use a JPEG, PNG, WebP, or GIF.' };
    }
    if (pick.fileSize != null && pick.fileSize > PROFILE_LIMITS.avatarMaxBytes) {
        return { ok: false, message: 'Image too large. Maximum size is 5MB.' };
    }
    return { ok: true };
}

/** MIME → filename extension, matching the endpoint's own table. */
const EXTENSIONS: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
};

/**
 * A picked image as React Native's multipart file part.
 *
 * RN's `FormData` takes `{ uri, name, type }` and streams the file off disk
 * itself; there is no `File` and no `Blob` to read it into first. That is the
 * one real difference from web's `uploadAvatarViaBff`, which appends a `File`
 * straight from an `<input type="file">`.
 *
 * The name is **derived from the validated MIME type**, never carried over from
 * the picker's `fileName`. The server does the same and for the same reason
 * (`users-avatar.ts`: a filename is attacker-controlled and `.html` in a
 * world-readable bucket is a stored-XSS primitive) — sending a name it would
 * only discard is pointless at best and misleading at worst.
 */
export function toAvatarFilePart(pick: AvatarPick): { uri: string; name: string; type: string } {
    const type = (pick.mimeType || '').split(';')[0]!.trim().toLowerCase();
    return {
        uri: pick.uri,
        name: `avatar.${EXTENSIONS[type] ?? 'jpg'}`,
        type,
    };
}
