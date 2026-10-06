import { z } from 'zod';
import { httpsUrl } from './records';

/**
 * Settings — the platform-agnostic half of the settings surface.
 *
 * The settings page used to be one 900-line component in `apps/web` holding
 * every group, every schema, and every string. `apps/mobile` grew its own
 * hand-written row list against the same product concepts, so the two drifted
 * on wording, ordering, and validation with nothing tying them together.
 *
 * This module is the tie: a **descriptor registry** plus the **profile form
 * schema**, both free of any rendering concern. Web renders these with
 * shadcn/Tailwind, mobile with NativeWind/RN primitives, but the sections that
 * exist, the order they appear in, what they're called, what's built yet, and
 * what counts as a valid handle are decided exactly once — here.
 *
 * Modelled on `types/channels.ts`, which already proved the pattern: a static
 * descriptor list the API and every client agree on.
 *
 * **What does NOT belong here:** components, icons-as-components, navigation
 * primitives, or anything importing React. Descriptors name an icon by *key*
 * and each app maps that key onto its own lucide package (`lucide-react` vs
 * `lucide-react-native`), because those export the same names but different
 * component types.
 */

// ---------------------------------------------------------------------------
// Platforms & icons
// ---------------------------------------------------------------------------

export const SettingsPlatformSchema = z.enum(['web', 'mobile']);
export type SettingsPlatform = z.infer<typeof SettingsPlatformSchema>;

/**
 * Icon keys, deliberately a closed set of names that exist in BOTH
 * `lucide-react` and `lucide-react-native`. Each app keeps a
 * `Record<SettingsIconKey, IconComponent>` map; adding a key here without
 * extending both maps is a type error on both sides, which is the point.
 */
export const SettingsIconKeySchema = z.enum([
    'user',
    'phone-forwarded',
    'shield-check',
    'voicemail',
    'bell',
    'building',
    'globe',
    'link',
    'mail',
    'trash',
    'key',
]);
export type SettingsIconKey = z.infer<typeof SettingsIconKeySchema>;

// ---------------------------------------------------------------------------
// Descriptors
// ---------------------------------------------------------------------------

export const SettingsSectionIdSchema = z.enum(['profile', 'calls', 'account', 'organizations']);
export type SettingsSectionId = z.infer<typeof SettingsSectionIdSchema>;

/**
 * One row inside a section — a concrete control or sub-screen.
 *
 * Both platforms read the same item list but land it differently: web renders
 * the real control inline on the section page, mobile pushes a sub-screen per
 * item. `comingSoon` is what keeps unbuilt capabilities visible as roadmap
 * without either app special-casing them.
 */
export interface SettingsItemDescriptor {
    id: string;
    label: string;
    /** One-line explanation rendered under the label. */
    blurb: string;
    icon: SettingsIconKey;
    /** Registered but not built — render greyed, non-interactive, "Soon". */
    comingSoon: boolean;
    /** Which apps surface this item at all. */
    platforms: readonly SettingsPlatform[];
}

export interface SettingsSectionDescriptor {
    id: SettingsSectionId;
    label: string;
    /** Subtitle on the hub row, and the section page's own description. */
    blurb: string;
    icon: SettingsIconKey;
    /**
     * Path segment under the settings root — `/settings/{segment}` on web,
     * `/settings/{segment}` on the Expo router too. Shared so deep links written
     * for one platform resolve on the other.
     */
    segment: string;
    platforms: readonly SettingsPlatform[];
    items: readonly SettingsItemDescriptor[];
}

/**
 * The settings information architecture. Order here is display order.
 *
 * Three sections, matching the IA `specs/channels.md` § Settings IA settled on
 * (*Profile / Call routing / Account & security*) once Bluesky became the
 * required login and outbound distribution became a per-prompt share button —
 * plus a web-only *Organizations* stub where team management will land.
 *
 * Account actions (sign out, delete) are deliberately NOT sections: sign-out
 * lives on the hub footer where it's one tap from anywhere, and deletion sits
 * in a danger block at the bottom of Account, behind a confirm dialog.
 */
export const SETTINGS_SECTIONS: readonly SettingsSectionDescriptor[] = [
    {
        id: 'profile',
        label: 'Public profile',
        blurb: 'Your name, handle, bio, and links — everything visitors see.',
        icon: 'user',
        segment: 'profile',
        platforms: ['web', 'mobile'],
        items: [
            {
                id: 'identity',
                label: 'Name & handle',
                blurb: 'How you appear at the top of your public page.',
                icon: 'user',
                comingSoon: false,
                platforms: ['web', 'mobile'],
            },
            {
                id: 'links',
                label: 'Bio & links',
                blurb: 'A short blurb plus up to five labelled links.',
                icon: 'link',
                comingSoon: false,
                platforms: ['web', 'mobile'],
            },
        ],
    },
    {
        id: 'calls',
        label: 'Call routing',
        blurb: 'How phone calls reach your inbox, and what callers hear.',
        icon: 'phone-forwarded',
        segment: 'calls',
        platforms: ['web', 'mobile'],
        items: [
            {
                id: 'voicemail-prompt',
                label: 'Voicemail prompt',
                // Needs no configuring to work: with nothing pinned, telephony
                // resolves the creator's newest live prompt at call time. This
                // item is the readout of that resolution; the pin below is what
                // overrides it.
                blurb: 'What callers respond to when they reach your inbox by phone.',
                icon: 'voicemail',
                comingSoon: false,
                platforms: ['web', 'mobile'],
            },
            {
                id: 'voicemail-pick-prompt',
                label: 'Pick a specific prompt instead',
                blurb: 'Pin one prompt as the greeting rather than following your latest.',
                icon: 'voicemail',
                // Both clients render this as a picker over
                // `PUT /users/me/voicemail/default`; the shared resolution and
                // eligibility rules are in ./voicemail.ts. Flipping this to
                // false is what moved it out of both "On the roadmap" groups,
                // so a client that keeps only the readout silently drops the
                // row — the two must land together.
                comingSoon: false,
                platforms: ['web', 'mobile'],
            },
            {
                id: 'call-forwarding',
                label: 'Call forwarding',
                blurb: 'Send missed personal calls to your Vox Pop inbox.',
                icon: 'phone-forwarded',
                comingSoon: false,
                platforms: ['web', 'mobile'],
            },
            {
                id: 'screening',
                label: 'Screening allowlist',
                blurb: 'Decide which callers ring through and which get screened.',
                icon: 'shield-check',
                // Mobile-only for now: screening is a call-killer feature of the
                // consumer app (specs/future/mobile-app.md § 6), not a creator
                // dashboard concern.
                comingSoon: false,
                platforms: ['mobile'],
            },
            {
                id: 'sip',
                label: 'SIP address',
                blurb: 'Point a VoIP softphone at your Vox Pop inbox.',
                icon: 'globe',
                comingSoon: false,
                // Advanced, desktop-shaped: a copyable address you paste into a
                // softphone config. Nothing to do with it on a handset.
                platforms: ['web'],
            },
            {
                id: 'ivr',
                label: 'Route callers to different prompts',
                blurb: 'A keypad menu that sends callers to the prompt they pick.',
                icon: 'phone-forwarded',
                // The menu itself has been live in apps/telephony all along
                // (`ivr-service.ts` reads the extension map, speaks the options
                // and records against the dialed one) — what was missing was
                // any way to PUT a code. Both clients now render that editor.
                //
                // Ships UNGATED per house policy. It only does anything with ≥2
                // live prompts, but that is a product fact (a menu needs two
                // things to choose between), not a tier gate — the free-tier
                // prompt cap that would have made it one was never built and is
                // under review. See docs/feature-gates.md § One live prompt.
                comingSoon: false,
                platforms: ['web', 'mobile'],
            },
        ],
    },
    {
        id: 'account',
        label: 'Account & security',
        blurb: 'Sign-in identity, two-factor, and notifications.',
        icon: 'shield-check',
        segment: 'account',
        platforms: ['web', 'mobile'],
        items: [
            {
                id: 'email',
                label: 'Email',
                blurb: 'Private. Used for account recovery only.',
                icon: 'mail',
                comingSoon: false,
                platforms: ['web', 'mobile'],
            },
            {
                id: 'notifications',
                label: 'Notifications',
                blurb: 'Alerts when someone replies to one of your prompts.',
                icon: 'bell',
                comingSoon: false,
                platforms: ['web', 'mobile'],
            },
            {
                id: 'two-factor',
                label: 'Two-factor authentication',
                blurb: 'Add a phone number as a second factor when you sign in.',
                icon: 'shield-check',
                comingSoon: false,
                platforms: ['web', 'mobile'],
            },
            {
                id: 'identity',
                label: 'Bluesky identity',
                blurb: 'The account you sign in with.',
                icon: 'globe',
                comingSoon: false,
                platforms: ['web', 'mobile'],
            },
            {
                id: 'organizations',
                label: 'Organizations',
                blurb: 'Teams and communities you belong to.',
                icon: 'building',
                comingSoon: false,
                // Web moved this to its own `organizations` section (below), which
                // is where org management will grow. Mobile keeps the read-only
                // list here: it is the consumer call-app and is not getting org
                // management, so a whole section of "Soon" rows would be noise.
                platforms: ['mobile'],
            },
            {
                id: 'api-keys',
                label: 'API keys',
                blurb: 'Let your own scripts export your replies’ audio.',
                icon: 'key',
                comingSoon: false,
                // Scripts are a desktop concern; the call-app has nowhere to paste a key.
                platforms: ['web'],
            },
            {
                id: 'delete-account',
                label: 'Delete account',
                blurb: 'Deactivate your account and release your handle.',
                icon: 'trash',
                comingSoon: false,
                platforms: ['web', 'mobile'],
            },
        ],
    },
    {
        id: 'organizations',
        label: 'Organizations',
        blurb: 'Teams you belong to, and the people and prompts you share.',
        icon: 'building',
        segment: 'organizations',
        // A STUB, on purpose. Orgs are not in launch scope (Brad, 2026-10-04):
        // the container and its 13 routes work, but nothing is scoped by an org
        // yet (`specs/organizations.md` § 2). This section exists so the
        // management screens have a home to land in. Memberships are real;
        // everything that changes an org is registered `comingSoon` until its
        // screen is built. Listed for everyone (Brad, 2026-10-04); the page is
        // locked behind Creator Pro unless the viewer already belongs to an org.
        platforms: ['web'],
        items: [
            {
                id: 'memberships',
                label: 'Your organizations',
                blurb: 'Teams and communities you belong to, and your role in each.',
                icon: 'building',
                comingSoon: false,
                platforms: ['web'],
            },
            {
                id: 'create-organization',
                label: 'Create an organization',
                blurb: 'Start a team for a show, network, or newsroom.',
                icon: 'building',
                // `POST /organizations` works; the gate it needs is
                // `organizations.create` in docs/features.yaml.
                comingSoon: true,
                platforms: ['web'],
            },
            {
                id: 'members',
                label: 'Members & invites',
                blurb: 'Invite teammates by email and choose who can manage the team.',
                icon: 'mail',
                comingSoon: true,
                platforms: ['web'],
            },
            {
                id: 'organization-profile',
                label: 'Organization profile',
                blurb: 'The name, avatar, and description on your team’s public page.',
                icon: 'globe',
                comingSoon: true,
                platforms: ['web'],
            },
        ],
    },
] as const;

/** Lookup a section by id. Throws on an unregistered id (exhaustive by construction). */
export function getSettingsSection(id: SettingsSectionId): SettingsSectionDescriptor {
    const section = SETTINGS_SECTIONS.find((s) => s.id === id);
    if (!section) throw new Error(`No settings section descriptor for id: ${id}`);
    return section;
}

/**
 * Lookup one item inside a section, by both ids.
 *
 * For screens that render a fixed layout over the registry rather than mapping
 * the item list in order — `apps/web`'s profile screen is one, because both of
 * its items share a single react-hook-form instance and cannot be rendered by a
 * generic `.map()`. Those screens still need their headings to come from the
 * descriptors rather than being re-typed, which is what this is for.
 *
 * Throws on an unregistered id, like `getSettingsSection`: the argument is a
 * literal written by a developer, not input, so a miss is a bug at the call site
 * and silently rendering an empty heading would hide it.
 */
export function getSettingsItem(
    sectionId: SettingsSectionId,
    itemId: string,
): SettingsItemDescriptor {
    const item = getSettingsSection(sectionId).items.find((i) => i.id === itemId);
    if (!item) throw new Error(`No settings item descriptor for ${sectionId}/${itemId}`);
    return item;
}

/**
 * Lookup a section by its **route segment**, for platforms that route settings
 * dynamically.
 *
 * `apps/web` has a folder per segment, so Next's router does this matching for
 * it and its pages call `getSettingsSection(id)` directly. `apps/mobile` routes
 * `/settings/[segment]` through one screen and has to resolve the segment at
 * runtime, which needs the mapping as data.
 *
 * Returns `null` rather than throwing: the argument is a URL segment, which is
 * to say untrusted input from a deep link, and an unknown one is a screen to
 * render — not a crash.
 */
export function getSettingsSectionBySegment(segment: string): SettingsSectionDescriptor | null {
    return SETTINGS_SECTIONS.find((s) => s.segment === segment) ?? null;
}

/** The sections one platform surfaces, in display order. */
export function settingsSectionsFor(platform: SettingsPlatform): SettingsSectionDescriptor[] {
    return SETTINGS_SECTIONS.filter((s) => s.platforms.includes(platform));
}

/** The items of one section that a platform surfaces, in display order. */
export function settingsItemsFor(
    section: SettingsSectionDescriptor,
    platform: SettingsPlatform,
): SettingsItemDescriptor[] {
    return section.items.filter((i) => i.platforms.includes(platform));
}

// ---------------------------------------------------------------------------
// Profile form — shared validation
// ---------------------------------------------------------------------------

/**
 * Field limits, exported so UI can render counters without re-deriving them.
 *
 * **These mirror `UpdateProfileRequestSchema` in `api-codecs.ts`** — the schema
 * the BFF actually validates `PATCH /users/me` against. Keep them in step: a
 * client limit looser than the server's is a form that passes validation and
 * then 400s on save.
 *
 * That is not hypothetical. The apps/web-local copy this replaced allowed a
 * 500-character bio and an unbounded handle while the server enforced 160 and
 * 20 — so a long bio was accepted by the form and rejected on submit with a
 * generic failure toast. Consolidating the two copies into one is what made the
 * drift visible.
 */
export const PROFILE_LIMITS = {
    handleMinLength: 3,
    handleMaxLength: 20,
    displayNameMaxLength: 50,
    bioMaxLength: 160,
    linkLabelMaxLength: 40,
    maxLinks: 5,
    /** Avatar upload ceiling, in bytes. */
    avatarMaxBytes: 5 * 1024 * 1024,
} as const;

/**
 * Image types the avatar endpoint stores.
 *
 * **Mirrors `IMAGE_EXTENSIONS` in the BFF's `users-avatar.ts`**, which derives
 * the stored object's extension from the validated MIME type and rejects
 * anything else outright. A client that gates on a bare `image/*` accepts the
 * HEIC an iPhone camera roll hands back and then eats a 400 after spending the
 * upload — so the accepted set is a shared rule, not a per-app one.
 */
export const AVATAR_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
export type AvatarMimeType = (typeof AVATAR_MIME_TYPES)[number];

/** Whether a picked file's MIME type is one the avatar endpoint will store. */
export function isAllowedAvatarType(mimeType: string | null | undefined): boolean {
    if (!mimeType) return false;
    // Browsers and pickers append parameters (`image/jpeg; charset=…`) and vary
    // in case; compare on the bare, lowercased essence.
    const essence = mimeType.split(';')[0]!.trim().toLowerCase();
    return (AVATAR_MIME_TYPES as readonly string[]).includes(essence);
}

/**
 * Whether a string is shaped like a contact email, for the account screen's
 * on-blur save.
 *
 * **Mirrors `z.string().email()` on the BFF's `PATCH /users/me`**, loosely and
 * on purpose: this exists to stop a plainly malformed address from costing a
 * round-trip and coming back as a generic 400 toast, not to be the authority on
 * what an address is. The server stays the authority; disagreement costs one
 * request and a specific server message, which is the failure mode we want.
 *
 * An empty string is NOT valid here — clearing the field is a separate
 * intention the caller handles before asking this, since `''` normalizes to
 * null server-side rather than being validated as an address.
 */
export function isValidContactEmail(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 254) return false;
    // One @, something either side, and a dot-bearing domain. Deliberately not
    // RFC 5322 — that regex is famously unreadable and still wrong at the edges.
    return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(trimmed);
}

/** Handles are lowercase alphanumerics plus underscore — no dots, no dashes. */
export const HANDLE_PATTERN = /^[a-z0-9_]+$/;

/**
 * Coerce raw keystrokes into a legal handle: lowercase, drop everything outside
 * the pattern. Both platforms run this on every change so the field can never
 * hold a value the schema would reject — the visible input IS the normalized
 * value, rather than a field that silently rewrites itself on submit.
 */
export function normalizeHandle(raw: string): string {
    return raw.toLowerCase().replace(/[^a-z0-9_]/g, '');
}

/**
 * Profile links render as `<a href>` on the public page, so the URL goes
 * through `httpsUrl()` rather than a bare `.url()` — plain `z.string().url()`
 * happily accepts `javascript:` and `data:`, which is a stored-XSS vector
 * (audit ref M7). The old apps/web-local copy of this schema used the bare
 * form; moving it into `@vox-pop/shared` is what surfaced that.
 */
export const ProfileLinkSchema = z.object({
    label: z.string().min(1, 'Label required').max(PROFILE_LIMITS.linkLabelMaxLength, 'Label too long'),
    url: httpsUrl(),
});
export type ProfileLink = z.infer<typeof ProfileLinkSchema>;

/**
 * Exactly the fields that appear on the public profile — the "Save public
 * profile" submit writes these and nothing else.
 *
 * Operational fields (`email`) are deliberately absent: they auto-save from
 * their own input under Account & security, and folding them in here would let
 * a stale `defaultValues` snapshot overwrite a value the user just changed on
 * another screen.
 */
export const ProfileFormSchema = z.object({
    handle: z
        .string()
        .min(PROFILE_LIMITS.handleMinLength, `Handle must be at least ${PROFILE_LIMITS.handleMinLength} characters`)
        .max(PROFILE_LIMITS.handleMaxLength, `Handle must be under ${PROFILE_LIMITS.handleMaxLength} characters`)
        // Stricter than the server's `/^[a-zA-Z0-9_]+$/` on purpose: handles are
        // rendered lowercase everywhere, so `normalizeHandle` lowercases on input
        // and this rejects anything that slipped past it.
        .regex(HANDLE_PATTERN, 'Only lowercase letters, numbers, and underscores'),
    displayName: z
        .string()
        .max(PROFILE_LIMITS.displayNameMaxLength, `Display name must be under ${PROFILE_LIMITS.displayNameMaxLength} characters`)
        .optional()
        .default(''),
    bio: z
        .string()
        .max(PROFILE_LIMITS.bioMaxLength, `Bio must be under ${PROFILE_LIMITS.bioMaxLength} characters`)
        .optional()
        .default(''),
    // Empty string is the "no website" value the form round-trips, so the union
    // keeps the field clearable without making it nullable on the wire.
    website: z.union([httpsUrl(), z.literal('')]).optional().default(''),
    links: z.array(ProfileLinkSchema).max(PROFILE_LIMITS.maxLinks, `Up to ${PROFILE_LIMITS.maxLinks} links`).default([]),
    showBlueskyPublicly: z.boolean().optional().default(false),
});
export type ProfileFormValues = z.infer<typeof ProfileFormSchema>;

/**
 * Availability of a candidate handle, as driven by
 * `GET /users/me/handle/available`. `idle` covers "too short", "unchanged", and
 * "the check failed" — all three mean *say nothing*, so they share a state.
 */
export const HandleAvailabilitySchema = z.enum(['idle', 'checking', 'available', 'taken']);
export type HandleAvailability = z.infer<typeof HandleAvailabilitySchema>;

/** Debounce before spending a request on an availability check, in ms. */
export const HANDLE_CHECK_DEBOUNCE_MS = 500;

/**
 * Whether a candidate handle is worth checking against the server at all.
 * Shared so both platforms burn the same (zero) requests on short or unchanged
 * input rather than each inventing its own threshold.
 */
export function shouldCheckHandle(candidate: string, currentHandle: string | null | undefined): boolean {
    if (!candidate || candidate.length < PROFILE_LIMITS.handleMinLength) return false;
    return candidate !== currentHandle;
}
