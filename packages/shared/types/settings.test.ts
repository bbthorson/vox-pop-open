import { describe, it, expect } from 'vitest';
import {
    AVATAR_MIME_TYPES,
    HANDLE_PATTERN,
    PROFILE_LIMITS,
    ProfileFormSchema,
    SETTINGS_GROUPS,
    SETTINGS_SECTIONS,
    getSettingsItem,
    getSettingsSection,
    getSettingsSectionBySegment,
    isAllowedAvatarType,
    normalizeHandle,
    settingsGroupsFor,
    settingsLock,
    settingsItemsFor,
    settingsSectionsFor,
    shouldCheckHandle,
} from './settings';

describe('settings descriptors', () => {
    it('has a unique id and segment per section', () => {
        const ids = SETTINGS_SECTIONS.map((s) => s.id);
        const segments = SETTINGS_SECTIONS.map((s) => s.segment);
        expect(new Set(ids).size).toBe(ids.length);
        expect(new Set(segments).size).toBe(segments.length);
    });

    it('has unique item ids within each section', () => {
        for (const section of SETTINGS_SECTIONS) {
            const itemIds = section.items.map((i) => i.id);
            expect(new Set(itemIds).size).toBe(itemIds.length);
        }
    });

    it('gives every section and item at least one platform', () => {
        for (const section of SETTINGS_SECTIONS) {
            expect(section.platforms.length).toBeGreaterThan(0);
            for (const item of section.items) {
                expect(item.platforms.length).toBeGreaterThan(0);
            }
        }
    });

    it('looks a section up by id', () => {
        expect(getSettingsSection('calls').segment).toBe('calls');
    });

    it('looks a section up by route segment, and answers null for an unknown one', () => {
        // `apps/mobile` resolves `/settings/[segment]` through this, so an
        // unknown segment must be a value it can render — not a throw.
        expect(getSettingsSectionBySegment('profile')?.id).toBe('profile');
        expect(getSettingsSectionBySegment('nope')).toBeNull();
        expect(getSettingsSectionBySegment('')).toBeNull();
    });

    it('routes every registered segment', () => {
        for (const section of SETTINGS_SECTIONS) {
            expect(getSettingsSectionBySegment(section.segment)).toBe(section);
        }
    });

    it('filters sections and items by platform', () => {
        // Both apps surface the core sections and the memberships list;
        // Web & embed, Inbound webhooks, and API & MCP are web-only. Below that
        // the divergence is at item level: screening and the SIP roadmap row are
        // mobile-only.
        expect(settingsSectionsFor('web').map((s) => s.id)).toEqual([
            'profile',
            'account',
            'notifications',
            'web-capture',
            'calls',
            'webhooks',
            'developers',
            'organizations',
        ]);
        expect(settingsSectionsFor('mobile').map((s) => s.id)).toEqual([
            'profile',
            'account',
            'notifications',
            'calls',
            'organizations',
        ]);

        const calls = getSettingsSection('calls');
        expect(settingsItemsFor(calls, 'web').map((i) => i.id)).not.toContain('screening');
        expect(settingsItemsFor(calls, 'mobile').map((i) => i.id)).toContain('screening');
    });

    it('keeps each group\'s sections together, in group order', () => {
        // The registry is meant to read the way the hub does.
        const groupOrder = SETTINGS_GROUPS.map((g) => g.id);
        const seen = SETTINGS_SECTIONS.map((s) => groupOrder.indexOf(s.group));
        expect(seen.every((g) => g >= 0)).toBe(true);
        expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    });

    it('groups the hub per platform, leaving out a group with nothing in it', () => {
        expect(settingsGroupsFor('web').map((g) => [g.id, g.sections.map((s) => s.id)])).toEqual([
            ['you', ['profile', 'account', 'notifications']],
            ['inbound', ['web-capture', 'calls', 'webhooks']],
            ['integrations', ['developers']],
            ['organizations', ['organizations']],
        ]);
        expect(settingsGroupsFor('mobile').map((g) => g.id)).toEqual(['you', 'inbound', 'organizations']);
    });

    it('keeps Account to identity and deletion, inbound levers under inbound, and API/MCP under integrations', () => {
        expect(getSettingsSection('account').items.map((i) => i.id)).toEqual([
            'identity',
            'phone-number',
            'delete-account',
        ]);
        expect(getSettingsSection('web-capture').items.map((i) => i.id)).toEqual([
            'hosted-pages',
            'embed-widget',
            'embed-branding',
        ]);
        expect(getSettingsSection('webhooks').items.map((i) => i.id)).toEqual(['inbound-webhooks']);
        expect(getSettingsSection('developers').items.map((i) => i.id)).toEqual(['api-keys', 'mcp']);
    });

    it('signs in with AT Protocol only: no email, no second factor of our own', () => {
        // Decided 2026-10-28. The phone number stays, but as the number that
        // resolves to this account, not as an authentication step.
        const account = getSettingsSection('account');
        const ids = account.items.map((i) => i.id);
        expect(ids).not.toContain('email');
        expect(ids).not.toContain('two-factor');
        expect(ids).toContain('phone-number');
    });

    it('registers SIP as an unbuilt, mobile-only capability', () => {
        // No account has a provisioned SIP endpoint, so web must not render an
        // address; the roadmap row is for the app acting as its own softphone.
        const sip = getSettingsItem('calls', 'sip');
        expect(sip.comingSoon).toBe(true);
        expect(sip.platforms).toEqual(['mobile']);
    });

    it('lists only memberships under organizations', () => {
        // Org management belongs to the org's own settings, not a person's.
        expect(getSettingsSection('organizations').items.map((i) => i.id)).toEqual(['memberships']);
    });

    it('orders call routing the way a call arrives: forwarding before the greeting', () => {
        const ids = getSettingsSection('calls').items.map((i) => i.id);
        expect(ids.indexOf('call-forwarding')).toBeLessThan(ids.indexOf('voicemail-prompt'));
    });
});

describe('settingsLock', () => {
    it('locks Phone & voicemail for a free account, naming the plan', () => {
        // Call forwarding is paid, and nothing else in the section acts without it.
        expect(settingsLock(getSettingsSection('calls'), 'free')).toEqual({
            feature: 'telephony.call-forwarding',
            requiredPlan: 'creator_pro',
            label: 'Creator Pro',
        });
    });

    it('unlocks it for Creator Pro', () => {
        expect(settingsLock(getSettingsSection('calls'), 'creator_pro')).toBeNull();
    });

    it('never locks a row whose feature is free, or that names none', () => {
        expect(settingsLock(getSettingsItem('calls', 'screening'), 'free')).toBeNull();
        expect(settingsLock(getSettingsSection('notifications'), 'free')).toBeNull();
    });

    it('locks no section but calls today', () => {
        const locked = SETTINGS_SECTIONS.filter((s) => settingsLock(s, 'free')).map((s) => s.id);
        expect(locked).toEqual(['calls']);
    });
});

describe('normalizeHandle', () => {
    it('lowercases and strips illegal characters', () => {
        expect(normalizeHandle('Bob.Thorson-99!')).toBe('bobthorson99');
        expect(normalizeHandle('  spaced out ')).toBe('spacedout');
        expect(normalizeHandle('snake_case_1')).toBe('snake_case_1');
    });

    it('always produces a value the pattern accepts', () => {
        for (const raw of ['ABC', 'a b c', '@@@', 'Ünïcödé']) {
            const normalized = normalizeHandle(raw);
            // Empty is legal output (the schema's min-length catches it later).
            if (normalized) expect(HANDLE_PATTERN.test(normalized)).toBe(true);
        }
    });
});

describe('shouldCheckHandle', () => {
    it('skips short, empty, and unchanged candidates', () => {
        expect(shouldCheckHandle('', 'bob')).toBe(false);
        expect(shouldCheckHandle('ab', 'bob')).toBe(false);
        expect(shouldCheckHandle('bob', 'bob')).toBe(false);
    });

    it('checks a changed candidate at or above the minimum length', () => {
        expect(shouldCheckHandle('bo1', 'bob')).toBe(true);
        expect(shouldCheckHandle('newhandle', null)).toBe(true);
    });
});

describe('ProfileFormSchema', () => {
    const valid = {
        handle: 'testuser',
        displayName: 'Test User',
        bio: 'hello',
        website: 'https://example.com',
        links: [{ label: 'Podcast', url: 'https://pod.example.com' }],
        showBlueskyPublicly: true,
    };

    it('accepts a complete profile', () => {
        expect(ProfileFormSchema.safeParse(valid).success).toBe(true);
    });

    it('accepts an empty website (the field is optional, not a URL-or-nothing trap)', () => {
        expect(ProfileFormSchema.safeParse({ ...valid, website: '' }).success).toBe(true);
    });

    it('rejects handles the normalizer would have stripped', () => {
        expect(ProfileFormSchema.safeParse({ ...valid, handle: 'Bad.Handle' }).success).toBe(false);
        expect(ProfileFormSchema.safeParse({ ...valid, handle: 'ab' }).success).toBe(false);
    });

    it('matches the server contract on the fields the BFF also bounds', () => {
        // Regression guard for the drift this schema consolidated: a client
        // limit looser than `UpdateProfileRequestSchema` means the form accepts
        // input that PATCH /users/me then 400s on.
        const overLongHandle = 'a'.repeat(PROFILE_LIMITS.handleMaxLength + 1);
        expect(ProfileFormSchema.safeParse({ ...valid, handle: overLongHandle }).success).toBe(false);
        expect(PROFILE_LIMITS.handleMaxLength).toBe(20);
        expect(PROFILE_LIMITS.bioMaxLength).toBe(160);
        expect(PROFILE_LIMITS.displayNameMaxLength).toBe(50);
        expect(PROFILE_LIMITS.maxLinks).toBe(5);
    });

    it('rejects dangerous URL schemes on both URL fields (audit ref M7)', () => {
        // Bare `z.string().url()` accepts these; `httpsUrl()` is what does not.
        expect(ProfileFormSchema.safeParse({ ...valid, website: 'javascript:alert(1)' }).success).toBe(false);
        expect(
            ProfileFormSchema.safeParse({
                ...valid,
                links: [{ label: 'x', url: 'javascript:alert(1)' }],
            }).success,
        ).toBe(false);
    });

    it('enforces the link ceiling', () => {
        const links = Array.from({ length: PROFILE_LIMITS.maxLinks + 1 }, (_, i) => ({
            label: `L${i}`,
            url: 'https://example.com',
        }));
        expect(ProfileFormSchema.safeParse({ ...valid, links }).success).toBe(false);
    });

    it('enforces the bio ceiling', () => {
        const bio = 'x'.repeat(PROFILE_LIMITS.bioMaxLength + 1);
        expect(ProfileFormSchema.safeParse({ ...valid, bio }).success).toBe(false);
    });
});

describe('isAllowedAvatarType', () => {
    it('accepts exactly what the avatar endpoint stores', () => {
        for (const type of AVATAR_MIME_TYPES) {
            expect(isAllowedAvatarType(type)).toBe(true);
        }
    });

    it('rejects image types the endpoint would 400 on', () => {
        // The case this rule exists for: an iPhone camera roll hands back HEIC,
        // which passes a bare `image/*` gate and then fails server-side.
        expect(isAllowedAvatarType('image/heic')).toBe(false);
        expect(isAllowedAvatarType('image/svg+xml')).toBe(false);
        expect(isAllowedAvatarType('application/pdf')).toBe(false);
    });

    it('tolerates case and parameters, and treats absence as not-allowed', () => {
        expect(isAllowedAvatarType('IMAGE/JPEG')).toBe(true);
        expect(isAllowedAvatarType('image/png; charset=binary')).toBe(true);
        expect(isAllowedAvatarType(null)).toBe(false);
        expect(isAllowedAvatarType(undefined)).toBe(false);
        expect(isAllowedAvatarType('')).toBe(false);
    });
});

describe('getSettingsItem', () => {
    it('returns the descriptor for a registered item', () => {
        expect(getSettingsItem('account', 'phone-number').label).toBe('Phone number');
    });

    it('throws on an unregistered id rather than rendering an empty heading', () => {
        // The argument is a literal written by a developer, not input, so a miss
        // is a bug at the call site.
        expect(() => getSettingsItem('account', 'nope')).toThrow(/No settings item descriptor/);
    });
});
