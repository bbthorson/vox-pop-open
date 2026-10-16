import { describe, it, expect, vi } from 'vitest';
import { isLocalDevStack, isProduction } from './runtime-env.js';

describe('runtime-env', () => {
    it('isProduction returns true when NODE_ENV is production', () => {
        vi.stubEnv('NODE_ENV', 'production');
        expect(isProduction()).toBe(true);
    });

    it('isProduction returns false when NODE_ENV is not production', () => {
        vi.stubEnv('NODE_ENV', 'development');
        expect(isProduction()).toBe(false);
    });

    it('isLocalDevStack returns true in development when VOXPOP_LOCAL_DEV is true', () => {
        vi.stubEnv('NODE_ENV', 'development');
        vi.stubEnv('VOXPOP_LOCAL_DEV', 'true');
        expect(isLocalDevStack()).toBe(true);
    });

    it('isLocalDevStack strictly returns false in production even if VOXPOP_LOCAL_DEV is true', () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('VOXPOP_LOCAL_DEV', 'true');
        expect(isLocalDevStack()).toBe(false);
    });
});
