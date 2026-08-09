import { CRM_LIMITS } from '@/sync/crm-wire';

/**
 * Tag list editing — pure, so the rules the chip row enforces are pinned by
 * tests rather than by whatever the component happened to do.
 *
 * Limits come from `CRM_LIMITS`, which mirrors the server codec, so the editor
 * refuses what the endpoint would refuse instead of accepting input that 400s
 * on a flush the user is no longer watching.
 *
 * **Case-insensitive identity, case-preserving storage.** "Investor" and
 * "investor" are one label to a person, so adding the second is a no-op — but
 * whichever spelling arrived first is the one kept, because silently
 * lower-casing what someone typed is its own small rudeness and makes proper
 * nouns look wrong. The same comparison is used by `mergeTags`, so a tag added
 * here and one arriving from another device collapse the same way.
 */

export const MAX_TAGS = CRM_LIMITS.maxTags;
export const MAX_TAG_LENGTH = CRM_LIMITS.tagMaxLength;

/** Why a tag could not be added — the message the editor shows, or null. */
export type TagRejection = 'empty' | 'duplicate' | 'full';

export interface TagAddResult {
    tags: string[];
    /** null when the tag was added. */
    rejected: TagRejection | null;
}

/**
 * Collapse raw keystrokes to the stored form: trimmed, internal whitespace
 * squeezed, and clipped to the server's per-tag ceiling.
 *
 * Clipped rather than rejected, because the realistic way a 64-character tag
 * happens is a paste, and silently keeping the first 64 characters of it is
 * more useful than refusing the paste outright.
 */
export function normalizeTag(raw: string): string {
    return raw.trim().replace(/\s+/g, ' ').slice(0, MAX_TAG_LENGTH);
}

/** Whether `tags` already holds this label, ignoring case. */
export function hasTag(tags: readonly string[], candidate: string): boolean {
    const key = normalizeTag(candidate).toLowerCase();
    return tags.some((tag) => tag.toLowerCase() === key);
}

/** Add a tag, reporting why if it did not land. Never mutates `tags`. */
export function addTag(tags: readonly string[], raw: string): TagAddResult {
    const tag = normalizeTag(raw);
    if (tag === '') return { tags: [...tags], rejected: 'empty' };
    if (hasTag(tags, tag)) return { tags: [...tags], rejected: 'duplicate' };
    // Checked after the duplicate test on purpose: re-adding a tag you already
    // have should read as "you already have it", not "you are full".
    if (tags.length >= MAX_TAGS) return { tags: [...tags], rejected: 'full' };
    return { tags: [...tags, tag], rejected: null };
}

/** Remove a tag by its exact stored value. Never mutates `tags`. */
export function removeTag(tags: readonly string[], tag: string): string[] {
    return tags.filter((existing) => existing !== tag);
}

/** The message shown when {@link addTag} refuses. */
export function tagRejectionMessage(rejection: TagRejection, tag: string): string {
    switch (rejection) {
        case 'empty':
            return 'Type something first.';
        case 'duplicate':
            return `“${normalizeTag(tag)}” is already on this contact.`;
        case 'full':
            return `That's the limit of ${MAX_TAGS} tags.`;
    }
}

/**
 * Decode a stored tags blob. Tolerant: anything unreadable degrades to no tags
 * rather than throwing, since both homes write this column and a row from a
 * newer build must not crash a contact screen.
 *
 * Lives here rather than in `services/people-wire.ts`, which used to hold an
 * identical copy and now re-exports this one — the editing rules and the codec
 * for the thing they edit belong together, and two `parseTags` was one too many.
 */
export function parseTags(raw: string | null | undefined): string[] {
    if (!raw) return [];
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((tag): tag is string => typeof tag === 'string');
    } catch {
        return [];
    }
}

/** The storable form for a column that is always written (the CRM mirror). */
export function serializeTags(tags: readonly string[]): string {
    return JSON.stringify(tags);
}

/**
 * The storable form for a NULLABLE column (`contacts.tags`).
 *
 * `null` rather than `'[]'` so "no tags" is one value and not two — which is
 * what lets `contacts.upsert`'s `COALESCE(excluded.tags, tags)` distinguish
 * "this import carries no tags" from "this import clears them".
 */
export function serializeTagsOrNull(tags: readonly string[]): string | null {
    return tags.length === 0 ? null : serializeTags(tags);
}
