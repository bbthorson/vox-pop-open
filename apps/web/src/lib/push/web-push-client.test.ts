// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { toPushDevice, urlBase64ToUint8Array } from './web-push-client';

describe('urlBase64ToUint8Array', () => {
    it('decodes the unpadded base64url form a VAPID public key is printed in', () => {
        // 65 bytes: 0x04 then 64 bytes, as an uncompressed P-256 point.
        const bytes = Uint8Array.from([4, ...Array.from({ length: 64 }, (_, i) => i * 3 + 250)].map((n) => n & 0xff));
        const base64Url = Buffer.from(bytes).toString('base64url');
        expect(base64Url).not.toMatch(/[=+/]/);

        expect(Array.from(urlBase64ToUint8Array(base64Url))).toEqual(Array.from(bytes));
    });
});

describe('toPushDevice', () => {
    const subscription = (json: unknown) => ({ toJSON: () => json }) as unknown as PushSubscription;

    it('turns a browser subscription into the web device the BFF stores', () => {
        const device = toPushDevice(
            subscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } }),
        );
        expect(device).toEqual({ kind: 'web', token: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } });
    });

    it('throws for a subscription without the keys encryption needs', () => {
        expect(() => toPushDevice(subscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc' }))).toThrow();
    });
});
