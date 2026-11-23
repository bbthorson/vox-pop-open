import { describe, it, expect, vi } from 'vitest';
import { CallForwardingService } from './call-forwarding';
import type { CallForwardingDependencies } from '../ports/call-forwarding-dependencies';

describe('CallForwardingService', () => {
    it('delegates findUidByPhoneNumber and preserves null results', async () => {
        const deps: CallForwardingDependencies = {
            findUidByPhoneNumber: vi.fn(async (phone: string) => (phone === '+15551112222' ? 'u-1' : null)),
            findUidByDedicatedNumber: vi.fn(async () => null),
        };
        const svc = new CallForwardingService(deps);

        expect(await svc.findUidByPhoneNumber('+15551112222')).toBe('u-1');
        expect(await svc.findUidByPhoneNumber('+15559990000')).toBeNull();
        expect(deps.findUidByPhoneNumber).toHaveBeenCalledWith('+15551112222');
    });

    it('delegates findUidByDedicatedNumber and preserves null results', async () => {
        const deps: CallForwardingDependencies = {
            findUidByPhoneNumber: vi.fn(async () => null),
            findUidByDedicatedNumber: vi.fn(async (num: string) => (num === '+18005550199' ? 'u-2' : null)),
        };
        const svc = new CallForwardingService(deps);

        expect(await svc.findUidByDedicatedNumber('+18005550199')).toBe('u-2');
        expect(await svc.findUidByDedicatedNumber('+18005550100')).toBeNull();
        expect(deps.findUidByDedicatedNumber).toHaveBeenCalledWith('+18005550199');
    });
});
