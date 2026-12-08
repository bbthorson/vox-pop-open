// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { adminHost, adminOrigin, requestHostname, isAdminHostRequest } from './admin-host';

describe('admin-host', () => {
    it('returns null/false when ADMIN_HOST is unset or blank', () => {
        vi.stubEnv('ADMIN_HOST', undefined);
        expect(adminHost()).toBeNull();
        expect(adminOrigin()).toBeNull();
        expect(isAdminHostRequest('admin.voxpop.audio')).toBe(false);

        vi.stubEnv('ADMIN_HOST', '   ');
        expect(adminHost()).toBeNull();
        expect(adminOrigin()).toBeNull();
    });

    it('normalizes ADMIN_HOST and derives an https origin', () => {
        vi.stubEnv('ADMIN_HOST', '  Admin.VoxPop.Audio  ');
        expect(adminHost()).toBe('admin.voxpop.audio');
        expect(adminOrigin()).toBe('https://admin.voxpop.audio');
    });

    it('strips port and case when matching request hostnames', () => {
        expect(requestHostname('Admin.VoxPop.Audio:3000')).toBe('admin.voxpop.audio');
        expect(requestHostname(null)).toBe('');
        expect(requestHostname(undefined)).toBe('');

        vi.stubEnv('ADMIN_HOST', 'admin.voxpop.audio');
        expect(isAdminHostRequest('ADMIN.VOXPOP.AUDIO:443')).toBe(true);
        expect(isAdminHostRequest('inbox.voxpop.audio')).toBe(false);
        expect(isAdminHostRequest(null)).toBe(false);
    });
});
