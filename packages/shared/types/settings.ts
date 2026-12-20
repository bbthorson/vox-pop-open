import { z } from 'zod';
import { PLAN_LABELS, hasPlan, requiredPlanFor, type RequiredPlan, type UserPlan } from './features';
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
    'phone',
    'trash',
    'key',
    'circle-user',
    'code',
    'palette',
    'plug',
]);
export type SettingsIconKey = z.infer<typeof SettingsIconKeySchema>;

// ---------------------------------------------------------------------------
// Descriptors
// ---------------------------------------------------------------------------

export const SettingsSectionIdSchema = z.enum([
    'profile',
    'account',
    'notifications',
    'web-capture',
    'calls',
    'webhooks',
    'developers',
    'organizations',
]);
export type SettingsSectionId = z.infer<typeof SettingsSectionIdSchema>;

/**
 * The labelled groups the hub sorts its rows into.
 *
 * Organized by direction / job so every lever that brings audio into your inbox
 * sits together, separate from external integrations that read or act on it:
 *
 * - `you` — who you are, your sign-in, and how this device notifies you.
 * - `inbound` — every inbound channel: hosted pages & embed widget, phone &
 *   voicemail (including SIP & screening), and inbound webhooks.
 * - `integrations` — external tools and scripts: API keys and the MCP server.
 * - `organizations` — the orgs you belong to. Each org's own settings belong to
 *   the org (`specs/organizations.md` § 11), so this group lists memberships and
 *   is the way in to them, never a copy of them.
 *
 * Billing (`specs/future/billing-stripe.md` § 7) arrives as a `plan` group of
 * its own between `inbound` and `integrations`, not as a row in Account.
 */
export const SettingsGroupIdSchema = z.enum(['you', 'inbound', 'integrations', 'organizations']);
export type SettingsGroupId = z.infer<typeof SettingsGroupIdSchema>;

export interface SettingsGroupDescriptor {
    id: SettingsGroupId;
    /** The small heading above the group's rows on the hub. */
    label: string;
}

/** Hub group order. Sections inside a group keep `SETTINGS_SECTIONS` order. */
export const SETTINGS_GROUPS: readonly SettingsGroupDescriptor[] = [
    { id: 'you', label: 'You' },
    { id: 'inbound', label: 'Inbound channels' },
    { id: 'integrations', label: 'Integrations & API' },
    { id: 'organizations', label: 'Organizations' },
];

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
    /**
     * The `docs/features.yaml` id this row is the setting for, if it is one.
     *
     * The link that keeps settings and the feature catalog honest with each
     * other. `features.test.ts` checks it: the id must exist; a row is
     * `comingSoon` exactly when its feature is `planned` or `building`; and a
     * feature that cites a settings screen as a surface must be linked from a
     * row. A paid feature's plan comes from `FEATURE_REQUIRED_PLAN` through
     * `settingsLock()`, so no client writes "Creator Pro" over a row by hand.
     *
     * A `string` rather than `FeatureId` because most linked features are free,
     * and only gated ones are in that enum.
     */
    feature?: string;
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
    /** Which hub group the section's row sits in. */
    group: SettingsGroupId;
    platforms: readonly SettingsPlatform[];
    items: readonly SettingsItemDescriptor[];
    /**
     * The feature the whole section depends on, if one does: nothing in it
     * acts without that feature. The hub marks the row locked from it (Phone &
     * voicemail needs call forwarding, which is paid). Same checks as an
     * item's `feature`.
     */
    feature?: string;
}

/**
 * The settings information architecture. Order here is display order within a
 * group; `SETTINGS_GROUPS` orders the groups. Keep each group's sections
 * together here so the list reads the way the hub does.
 *
 * Personal settings only. Sign-in is AT Protocol (Bluesky) and nothing else, so
 * there is no email, no password and no second factor of our own here: the
 * user's PDS does authentication. Organization settings live with the
 * organization, not in this list — a person's settings show only which orgs
 * they belong to (decided 2026-10-28).
 *
 * Account actions are deliberately NOT sections: sign-out lives on the hub
 * footer where it's one tap from anywhere, and deletion sits in a danger block
 * at the bottom of Account, behind a confirm dialog.
 */
export const SETTINGS_SECTIONS: readonly SettingsSectionDescriptor[] = [
    {
        id: 'profile',
        label: 'Public profile',
        blurb: 'Your name, photo, bio, and links — what visitors see.',
        icon: 'user',
        segment: 'profile',
        group: 'you',
        feature: 'identity.public-profile',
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
        id: 'account',
        label: 'Account',
        blurb: 'Your Bluesky sign-in, your phone number, and deleting your account.',
        icon: 'circle-user',
        segment: 'account',
        group: 'you',
        platforms: ['web', 'mobile'],
        items: [
            {
                id: 'identity',
                label: 'Bluesky identity',
                blurb: 'The account you sign in with.',
                icon: 'globe',
                comingSoon: false,
                platforms: ['web', 'mobile'],
                feature: 'identity.atproto',
            },
            {
                id: 'phone-number',
                label: 'Phone number',
                // NOT a second factor: nothing asks for it at sign-in. It is
                // the number that resolves to this account when it calls in or
                // verifies on a reply page (`findOrCreateAuthUserByPhone`), so
                // a voicemail you leave and a reply you record land as you.
                // Call forwarding does not use it — that wizard takes its own.
                blurb: 'Calls and replies from this number count as you.',
                icon: 'phone',
                comingSoon: false,
                platforms: ['web', 'mobile'],
                feature: 'identity.phone-number',
            },
            {
                id: 'atmosphere-posting',
                label: 'Atmosphere posting',
                blurb: 'Allow Vox Pop to publish prompt videos you choose from the share dialog.',
                icon: 'plug',
                comingSoon: false,
                platforms: ['web'],
                feature: 'atmosphere.posting',
            },
            {
                id: 'delete-account',
                label: 'Delete account',
                blurb: 'Deactivate your account and release your handle.',
                icon: 'trash',
                comingSoon: false,
                platforms: ['web', 'mobile'],
                feature: 'identity.account-deactivation',
            },
        ],
    },
    {
        id: 'notifications',
        label: 'Notifications',
        blurb: 'When and where Vox Pop tells you about new replies.',
        icon: 'bell',
        segment: 'notifications',
        group: 'you',
        platforms: ['web', 'mobile'],
        items: [
            {
                id: 'push',
                label: 'Push notifications',
                // Per device on both platforms: a browser on web, the phone in
                // your hand on mobile. Neither switch silences the other.
                blurb: 'Alerts on this device when someone replies to one of your prompts.',
                icon: 'bell',
                comingSoon: false,
                platforms: ['web', 'mobile'],
            },
        ],
    },
    {
        id: 'web-capture',
        label: 'Web & embed',
        blurb: 'Your hosted prompt pages, embeddable recorder, and widget branding.',
        icon: 'globe',
        segment: 'web-capture',
        group: 'inbound',
        platforms: ['web'],
        items: [
            {
                id: 'hosted-pages',
                label: 'Hosted pages',
                blurb: 'Your public profile and prompt pages on Vox Pop where anyone can reply.',
                icon: 'globe',
                comingSoon: false,
                platforms: ['web'],
                feature: 'capture.web-recording',
            },
            {
                id: 'embed-widget',
                label: 'Embed widget',
                blurb: 'Put a prompt and its record button on your own site with two lines of HTML.',
                icon: 'code',
                comingSoon: false,
                platforms: ['web'],
                feature: 'capture.embed-widget',
            },
            {
                id: 'embed-branding',
                label: 'Widget branding',
                blurb: 'Match your embedded recorder’s colors, logos, and styling to your site.',
                icon: 'palette',
                comingSoon: true,
                platforms: ['web'],
                feature: 'capture.embed-branding',
            },
        ],
    },
    {
        id: 'calls',
        label: 'Phone & voicemail',
        blurb: 'How phone calls reach your inbox, and what callers hear.',
        icon: 'phone-forwarded',
        segment: 'calls',
        group: 'inbound',
        feature: 'telephony.call-forwarding',
        platforms: ['web', 'mobile'],
        // Order follows a call: how it gets in first, then what the caller hears.
        // The greeting and the keypad menu do nothing until a call can arrive.
        items: [
            {
                id: 'call-forwarding',
                label: 'Call forwarding',
                blurb: 'Send missed personal calls to your Vox Pop inbox.',
                icon: 'phone-forwarded',
                comingSoon: false,
                platforms: ['web', 'mobile'],
                feature: 'telephony.call-forwarding',
            },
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
                feature: 'telephony.ivr-door',
            },
            {
                id: 'voicemail-pick-prompt',
                label: 'Pick a specific prompt instead',
                blurb: 'Pin one prompt as the greeting rather than following your latest.',
                icon: 'voicemail',
                // Both clients render this as a picker over
                // `PUT /users/me/voicemail/default`; the shared resolution and
                // eligibility rules are in ./voicemail.ts.
                comingSoon: false,
                platforms: ['web', 'mobile'],
                feature: 'telephony.ivr-door',
            },
            {
                id: 'ivr',
                label: 'Route callers to different prompts',
                blurb: 'A keypad menu that sends callers to the prompt they pick.',
                icon: 'phone-forwarded',
                // The menu itself lives in apps/telephony (`ivr-service.ts`
                // reads the extension map, speaks the options and records
                // against the dialed one); both clients edit the codes.
                //
                // Ungated: it only does anything with ≥2 live prompts, but that
                // is a product fact (a menu needs two things to choose between),
                // not a tier gate. See docs/feature-gates.md § One live prompt.
                comingSoon: false,
                platforms: ['web', 'mobile'],
                feature: 'telephony.ivr-door',
            },
            {
                id: 'screening',
                label: 'Screening allowlist',
                blurb: 'Decide which callers ring through and which get screened.',
                icon: 'shield-check',
                // Mobile-only: screening is a call-killer feature of the
                // consumer app (specs/future/mobile-app.md § 6), not a creator
                // dashboard concern.
                comingSoon: false,
                platforms: ['mobile'],
                feature: 'inbox.screening',
            },
            {
                id: 'sip',
                label: 'Answer in the app',
                blurb: 'Take calls to your Vox Pop inbox over the internet, right in the app.',
                icon: 'globe',
                // Aspirational (2026-10-28). Nothing provisions a SIP endpoint
                // for an account today — no code writes `user_sip` — so web no
                // longer prints a `sip:handle@domain` address nobody can dial.
                // The intended home is a later mobile app acting as its own
                // softphone, hence mobile-only — routing by app identity, not a
                // public `sip:` address (specs/future/cloud-call-routing.md
                // § 4). `telephony.sip` in docs/features.yaml.
                comingSoon: true,
                platforms: ['mobile'],
                feature: 'telephony.sip',
            },
        ],
    },
    {
        id: 'webhooks',
        label: 'Inbound webhooks',
        blurb: 'Push audio from your own phone number, PBX, or automation straight to your inbox.',
        icon: 'link',
        segment: 'webhooks',
        group: 'inbound',
        platforms: ['web'],
        items: [
            {
                id: 'inbound-webhooks',
                label: 'Inbound webhooks',
                blurb: 'Push audio from your own phone number, PBX, or script straight to your inbox.',
                icon: 'link',
                comingSoon: false,
                platforms: ['web'],
                feature: 'inbox.inbound-webhooks',
            },
        ],
    },
    {
        id: 'developers',
        label: 'API & MCP',
        blurb: 'API keys for your scripts and the MCP server for AI assistants.',
        icon: 'plug',
        segment: 'developers',
        group: 'integrations',
        platforms: ['web'],
        items: [
            {
                id: 'api-keys',
                label: 'API keys',
                blurb: 'Let your own scripts export replies or push audio through the API.',
                icon: 'key',
                comingSoon: false,
                // Scripts are a desktop concern; the call-app has nowhere to paste a key.
                platforms: ['web'],
                feature: 'inbox.bulk-export',
            },
            {
                id: 'mcp',
                label: 'MCP server',
                blurb: 'Connect Claude, Cursor, or any MCP client to read your prompts and replies.',
                icon: 'plug',
                comingSoon: false,
                platforms: ['web'],
            },
        ],
    },
    {
        id: 'organizations',
        label: 'Organizations',
        blurb: 'Teams you belong to, and your role in each.',
        icon: 'building',
        segment: 'organizations',
        group: 'organizations',
        // Memberships only (2026-10-28). Managing an org — creating one,
        // members, its profile — is the org's own settings, not a row in a
        // person's (`specs/organizations.md` § 11). Both hubs list this
        // section only to someone who already belongs to an org.
        platforms: ['web', 'mobile'],
        items: [
            {
                id: 'memberships',
                label: 'Your organizations',
                blurb: 'Teams and communities you belong to, and your role in each.',
                icon: 'building',
                comingSoon: false,
                platforms: ['web', 'mobile'],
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

/** A hub group with the sections one platform surfaces in it. */
export interface SettingsGroupWithSections extends SettingsGroupDescriptor {
    sections: SettingsSectionDescriptor[];
}

/**
 * The hub, as one platform draws it: groups in `SETTINGS_GROUPS` order, each
 * holding its sections in `SETTINGS_SECTIONS` order. A group with nothing for
 * the platform is left out, so mobile has no empty "Developers" heading.
 *
 * Both hubs render this rather than grouping `settingsSectionsFor()`
 * themselves, so a section's group is decided once, here, for both apps.
 */
export function settingsGroupsFor(platform: SettingsPlatform): SettingsGroupWithSections[] {
    const sections = settingsSectionsFor(platform);
    return SETTINGS_GROUPS.map((group) => ({
        ...group,
        sections: sections.filter((s) => s.group === group.id),
    })).filter((group) => group.sections.length > 0);
}

/**
 * Why a settings row is locked for someone, if it is: the plan its feature
 * needs and that plan's name. Derived from the row's `feature` and
 * `FEATURE_REQUIRED_PLAN`, never written per client.
 */
export interface SettingsLock {
    feature: string;
    requiredPlan: RequiredPlan;
    /** "Creator Pro" — what the hub prints under the row. */
    label: string;
}

/**
 * The lock on a section or item for someone on `plan`, or `null` when there is
 * none: no linked feature, a free one, or a plan that already covers it.
 */
export function settingsLock(
    descriptor: { feature?: string },
    plan: UserPlan,
): SettingsLock | null {
    if (!descriptor.feature) return null;
    const required = requiredPlanFor(descriptor.feature);
    if (!required || hasPlan(plan, required)) return null;
    return { feature: descriptor.feature, requiredPlan: required, label: PLAN_LABELS[required] };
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
 * A Vox Pop handle as the user types it: the onboarding step and the settings
 * field for an account with no atproto handle.
 */
export const ProfileHandleSchema = z
    .string()
    .min(PROFILE_LIMITS.handleMinLength, `Handle must be at least ${PROFILE_LIMITS.handleMinLength} characters`)
    .max(PROFILE_LIMITS.handleMaxLength, `Handle must be under ${PROFILE_LIMITS.handleMaxLength} characters`)
    // Stricter than the server's `/^[a-zA-Z0-9_]+$/` on purpose: handles are
    // rendered lowercase everywhere, so `normalizeHandle` lowercases on input
    // and this rejects anything that slipped past it.
    .regex(HANDLE_PATTERN, 'Only lowercase letters, numbers, and underscores');

/**
 * Exactly the fields that appear on the public profile — the "Save public
 * profile" submit writes these and nothing else.
 *
 * `handle` is optional because an account with a linked atproto account goes
 * by that handle and has nothing to edit (specs/future/replier-atproto-identity.md
 * § 7): the form leaves the field out for it. For anyone else the form starts
 * it at `''`, which fails the minimum length, so it is still required there.
 */
export const ProfileFormSchema = z.object({
    handle: ProfileHandleSchema.optional(),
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
