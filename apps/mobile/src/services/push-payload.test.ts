import { describe, expect, it } from 'vitest';
import { replyHrefFromPushData, replyIdFromPushData } from './push-payload';

/** The payload `notifyNewReply` actually builds, as it arrives on the device. */
function serverPayload(over: Record<string, string> = {}) {
    return {
        url: 'https://inbox.voxpop.audio/dashboard',
        postId: 'reply-abc',
        ...over,
    };
}

describe('replyIdFromPushData', () => {
    it('reads the reply id the BFF sends', () => {
        expect(replyIdFromPushData(serverPayload())).toBe('reply-abc');
    });

    it('prefers postId over the url, which points at the web dashboard root', () => {
        // The regression this guards: following `url` would route every push to
        // whatever `/dashboard` maps to on mobile — i.e. nowhere useful — while
        // the id sat right beside it.
        expect(replyIdFromPushData(serverPayload())).toBe('reply-abc');
    });

    it('falls back to a /replies/ path in the url when postId is absent', () => {
        // Not what the server sends today. Kept so a server that starts sending
        // a deep link routes correctly without shipping a new app build.
        expect(
            replyIdFromPushData({ url: 'https://inbox.voxpop.audio/replies/reply-xyz' }),
        ).toBe('reply-xyz');
    });

    it('stops at a query or fragment boundary in the url fallback', () => {
        expect(replyIdFromPushData({ url: '/replies/reply-1?from=push' })).toBe('reply-1');
        expect(replyIdFromPushData({ url: '/replies/reply-2#transcript' })).toBe('reply-2');
        expect(replyIdFromPushData({ url: '/replies/reply-3/notes' })).toBe('reply-3');
    });

    it('percent-decodes an id taken out of a url', () => {
        expect(replyIdFromPushData({ url: '/replies/at%3A%2F%2Fdid' })).toBe('at://did');
    });

    it('takes the first candidate that names a reply', () => {
        // content.data is empty when the app is opened from the system tray on
        // some Android builds; the raw Firebase message still carries the data.
        expect(replyIdFromPushData({}, serverPayload())).toBe('reply-abc');
        expect(replyIdFromPushData(undefined, null, serverPayload())).toBe('reply-abc');
    });

    it('ignores non-object and malformed candidates instead of throwing', () => {
        // This runs on a notification tap. A crash there is the one outcome
        // worse than not navigating.
        expect(replyIdFromPushData(undefined)).toBeNull();
        expect(replyIdFromPushData('reply-abc')).toBeNull();
        expect(replyIdFromPushData(42, [], null)).toBeNull();
        expect(replyIdFromPushData({ postId: 7, url: 12 })).toBeNull();
    });

    it('treats a blank id as no id', () => {
        expect(replyIdFromPushData({ postId: '   ' })).toBeNull();
        expect(replyIdFromPushData({ postId: '' })).toBeNull();
    });

    it('keeps unknown keys from breaking a payload that still routes', () => {
        // The notification data is the server's to grow. A strict schema would
        // reject the whole message over a field this build has never seen.
        expect(replyIdFromPushData({ ...serverPayload(), kind: 'reply', v: '2' })).toBe(
            'reply-abc',
        );
    });

    it('returns null for a push that names no reply', () => {
        expect(replyIdFromPushData({ url: 'https://inbox.voxpop.audio/dashboard' })).toBeNull();
        expect(replyIdFromPushData({})).toBeNull();
    });
});

describe('replyHrefFromPushData', () => {
    it('builds the detail route expo-router serves at app/replies/[id].tsx', () => {
        expect(replyHrefFromPushData(serverPayload())).toBe('/replies/reply-abc');
    });

    it('encodes an id that is not path-safe', () => {
        expect(replyHrefFromPushData({ postId: 'at://did:plc:x/app.post/1' })).toBe(
            '/replies/at%3A%2F%2Fdid%3Aplc%3Ax%2Fapp.post%2F1',
        );
    });

    it('returns null rather than a route to nowhere', () => {
        expect(replyHrefFromPushData({})).toBeNull();
    });
});
