import { describe, it, expect, afterEach } from 'vitest';
import { isUsingEmulator, isProduction } from './runtime-env.js';

describe('runtime-env', () => {
    const origNodeEnv = process.env.NODE_ENV;
    const origEmulator = process.env.VOXPOP_USE_EMULATOR;

    afterEach(() => {
        process.env.NODE_ENV = origNodeEnv;
        if (origEmulator !== undefined) {
            process.env.VOXPOP_USE_EMULATOR = origEmulator;
        } else {
            delete process.env.VOXPOP_USE_EMULATOR;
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

    it('isUsingEmulator returns true in development when VOXPOP_USE_EMULATOR is true', () => {
        process.env.NODE_ENV = 'development';
        process.env.VOXPOP_USE_EMULATOR = 'true';
        expect(isUsingEmulator()).toBe(true);
    });

    it('isUsingEmulator strictly returns false in production even if VOXPOP_USE_EMULATOR is true', () => {
        process.env.NODE_ENV = 'production';
        process.env.VOXPOP_USE_EMULATOR = 'true';
        expect(isUsingEmulator()).toBe(false);
    });
});
