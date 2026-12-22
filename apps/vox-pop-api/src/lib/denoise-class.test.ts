import { describe, it, expect, vi } from 'vitest';

vi.mock('./ports/bindings.js', () => ({
    loadUserProfile: vi.fn(),
    organizationService: { getOrganization: vi.fn() },
}));

import { makeOrganizationView, makeProfile } from '../testing/factories.js';

const { loadUserProfile, organizationService } = await import('./ports/bindings.js');
const { denoiseClassForOrg, denoiseClassForUser } = await import('./denoise-class.js');

describe('denoiseClassForUser', () => {
    it('gives creator_pro the premium class and every other plan standard', async () => {
        vi.mocked(loadUserProfile).mockResolvedValueOnce(makeProfile({ id: 'u-pro', handle: 'pro', displayName: 'Pro', tier: 'creator_pro' }));
        expect(await denoiseClassForUser('u-pro')).toBe('premium');

        vi.mocked(loadUserProfile).mockResolvedValueOnce(makeProfile({ id: 'u-free', handle: 'free', displayName: 'Free', tier: 'free' }));
        expect(await denoiseClassForUser('u-free')).toBe('standard');
    });

    it('fails to standard: no uid, no profile, or a failed read', async () => {
        expect(await denoiseClassForUser(undefined)).toBe('standard');

        vi.mocked(loadUserProfile).mockResolvedValueOnce(null);
        expect(await denoiseClassForUser('u-new')).toBe('standard');

        vi.mocked(loadUserProfile).mockRejectedValueOnce(new Error('db down'));
        expect(await denoiseClassForUser('u-x')).toBe('standard');
    });
});

describe('denoiseClassForOrg', () => {
    it("follows the org's plan, not a member's", async () => {
        vi.mocked(organizationService.getOrganization).mockResolvedValueOnce(makeOrganizationView({ record: { tier: 'business' } }));
        expect(await denoiseClassForOrg('org-paid')).toBe('premium');

        vi.mocked(organizationService.getOrganization).mockResolvedValueOnce(makeOrganizationView({ record: { tier: 'free' } }));
        expect(await denoiseClassForOrg('org-free')).toBe('standard');
    });

    it('fails to standard for a missing org or a failed read', async () => {
        vi.mocked(organizationService.getOrganization).mockResolvedValueOnce(null);
        expect(await denoiseClassForOrg('org-gone')).toBe('standard');

        vi.mocked(organizationService.getOrganization).mockRejectedValueOnce(new Error('db down'));
        expect(await denoiseClassForOrg('org-x')).toBe('standard');
    });
});
