import { deriveAuthEmulatorUrl } from './dev';

/**
 * `deriveAuthEmulatorUrl` feeds `auth().useEmulator()`, which parses its input
 * with `/^http:\/\/([\w\d-.]+):(\d+)$/` and throws on anything else. A wrong
 * value here therefore fails at app start rather than at the button press, and
 * the message ("unable to parse host and port") does not name the env var that
 * produced it. These cases pin the shape.
 */
describe('deriveAuthEmulatorUrl', () => {
    it('swaps the web port for the auth emulator port', () => {
        expect(deriveAuthEmulatorUrl('http://192.168.1.10:3000')).toBe('http://192.168.1.10:9099');
        expect(deriveAuthEmulatorUrl('http://localhost:3000')).toBe('http://localhost:9099');
    });

    it('handles an origin with no port at all', () => {
        expect(deriveAuthEmulatorUrl('http://my-dev-box.local')).toBe(
            'http://my-dev-box.local:9099',
        );
    });

    it('refuses to derive from an https origin', () => {
        // AT-Proto sign-in needs a tunnelled apps/web so the PDS can reach the OAuth
        // callback, and that origin is https. useEmulator() only accepts http,
        // so the honest answer is null — the override is the way through.
        expect(deriveAuthEmulatorUrl('https://voxpop.ngrok.app')).toBeNull();
    });

    it('returns null for input that is not an origin', () => {
        expect(deriveAuthEmulatorUrl('')).toBeNull();
        expect(deriveAuthEmulatorUrl('192.168.1.10:3000')).toBeNull();
        expect(deriveAuthEmulatorUrl('http://192.168.1.10:3000/api')).toBeNull();
    });

    it('lets an explicit override win, in either accepted shape', () => {
        // `host:port` is how FIREBASE_AUTH_EMULATOR_HOST is written everywhere
        // else in the repo; the full URL is what useEmulator wants.
        expect(deriveAuthEmulatorUrl('http://localhost:3000', '10.0.2.2:9099')).toBe(
            'http://10.0.2.2:9099',
        );
        expect(deriveAuthEmulatorUrl('http://localhost:3000', 'http://10.0.2.2:9099')).toBe(
            'http://10.0.2.2:9099',
        );
        expect(deriveAuthEmulatorUrl('https://voxpop.ngrok.app', '192.168.1.10:9099')).toBe(
            'http://192.168.1.10:9099',
        );
    });

    it('rejects a malformed override instead of falling back to the web URL', () => {
        // Falling back would silently ignore what the developer asked for and
        // connect somewhere else, which is worse than failing to connect.
        expect(deriveAuthEmulatorUrl('http://localhost:3000', 'not a url')).toBeNull();
        expect(deriveAuthEmulatorUrl('http://localhost:3000', '10.0.2.2')).toBeNull();
    });

    it('ignores surrounding whitespace, which .env files pick up easily', () => {
        expect(deriveAuthEmulatorUrl(' http://192.168.1.10:3000 ')).toBe(
            'http://192.168.1.10:9099',
        );
        expect(deriveAuthEmulatorUrl('http://localhost:3000', '  ')).toBe('http://localhost:9099');
    });
});
