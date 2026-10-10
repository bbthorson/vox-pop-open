import { describe, it, expect, afterEach } from 'vitest';
import { isLocalDevStack, isProduction } from './runtime-env.js';

describe('runtime-env', () => {
    const origNodeEnv = process.env.NODE_ENV;
    const origLocalDev = process.env.VOXPOP_LOCAL_DEV;

    afterEach(() => {
        process.env.NODE_ENV = origNodeEnv;
        if (origLocalDev !== undefined) {
            process.env.VOXPOP_LOCAL_DEV = origLocalDev;
        } else {
            delete process.env.VOXPOP_LOCAL_DEV;
        }
    });

    it('isProduction returns true when NODE_ENV is production', () => {
        process.env.NODE_ENV = 'production';
        expect(isProduction()).toBe(true);
    });

    it('isProduction returns false when NODE_ENV is not production', () => {
        process.env.NODE_ENV = 'development';
        expect(isProduction()).toBe(false);
    });

    it('isLocalDevStack returns true in development when VOXPOP_LOCAL_DEV is true', () => {
        process.env.NODE_ENV = 'development';
        process.env.VOXPOP_LOCAL_DEV = 'true';
        expect(isLocalDevStack()).toBe(true);
    });

    it('isLocalDevStack strictly returns false in production even if VOXPOP_LOCAL_DEV is true', () => {
        process.env.NODE_ENV = 'production';
        process.env.VOXPOP_LOCAL_DEV = 'true';
        expect(isLocalDevStack()).toBe(false);
    });
});
