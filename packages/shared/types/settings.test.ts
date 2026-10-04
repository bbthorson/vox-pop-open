import { describe, it, expect } from 'vitest';
import {
    AVATAR_MIME_TYPES,
    HANDLE_PATTERN,
    PROFILE_LIMITS,
    ProfileFormSchema,
    SETTINGS_SECTIONS,
    getSettingsItem,
    getSettingsSection,
    getSettingsSectionBySegment,
    isAllowedAvatarType,
    isValidContactEmail,
    normalizeHandle,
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
        // Both apps surface the three core sections; the org-management stub is
        // web-only. Below that the divergence is at item level (SIP is web-only,
        // screening is mobile-only, mobile keeps its org list under Account).
        expect(settingsSectionsFor('web').map((s) => s.id)).toEqual(['profile', 'calls', 'account', 'organizations']);
        expect(settingsSectionsFor('mobile').map((s) => s.id)).toEqual(['profile', 'calls', 'account']);

        const account = getSettingsSection('account');
        expect(settingsItemsFor(account, 'mobile').map((i) => i.id)).toContain('organizations');
        expect(settingsItemsFor(account, 'web').map((i) => i.id)).not.toContain('organizations');

        const calls = getSettingsSection('calls');
        expect(settingsItemsFor(calls, 'web').map((i) => i.id)).toContain('sip');
        expect(settingsItemsFor(calls, 'web').map((i) => i.id)).not.toContain('screening');
        expect(settingsItemsFor(calls, 'mobile').map((i) => i.id)).toContain('screening');
        expect(settingsItemsFor(calls, 'mobile').map((i) => i.id)).not.toContain('sip');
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

describe('isValidContactEmail', () => {
    it.each([
        'brad@example.com',
        'a.b+tag@sub.example.co.uk',
        '  padded@example.com  ',
    ])('accepts %s', (value) => {
        expect(isValidContactEmail(value)).toBe(true);
    });

    it.each([
        ['empty', ''],
        ['whitespace only', '   '],
        ['no @', 'not-an-email'],
        ['no domain dot', 'brad@localhost'],
        ['no local part', '@example.com'],
        ['two @', 'a@b@example.com'],
        ['spaces inside', 'brad smith@example.com'],
    ])('rejects %s', (_label, value) => {
        expect(isValidContactEmail(value)).toBe(false);
    });

    it('rejects an address past the RFC length ceiling', () => {
        expect(isValidContactEmail(`${'a'.repeat(250)}@example.com`)).toBe(false);
    });

    it('treats an empty string as invalid rather than as "clear the field"', () => {
        // Clearing is a separate intention the caller resolves before asking —
        // `''` normalizes to null server-side instead of being validated.
        expect(isValidContactEmail('')).toBe(false);
    });
});

describe('getSettingsItem', () => {
    it('returns the descriptor for a registered item', () => {
        expect(getSettingsItem('account', 'two-factor').label).toBe('Two-factor authentication');
    });

    it('throws on an unregistered id rather than rendering an empty heading', () => {
        // The argument is a literal written by a developer, not input, so a miss
        // is a bug at the call site.
        expect(() => getSettingsItem('account', 'nope')).toThrow(/No settings item descriptor/);
    });
});
