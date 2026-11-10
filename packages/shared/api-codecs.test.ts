import { describe, it, expect } from 'vitest';
import { PushDeviceSchema, isKnownPushServiceEndpoint } from './api-codecs';

describe('isKnownPushServiceEndpoint', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://autopush.push.services.mozilla.com/wpush/v2/abc',
    'https://db5p.notify.windows.com/w/?token=abc',
    'https://web.push.apple.com/abc',
    'https://api.push.apple.com/3/device/abc',
  ])('accepts %s', (endpoint) => {
    expect(isKnownPushServiceEndpoint(endpoint)).toBe(true);
  });

  it.each([
    ['an arbitrary host', 'https://attacker.example/hook'],
    ['a look-alike suffix', 'https://fcm.googleapis.com.attacker.example/x'],
    ['a look-alike prefix', 'https://evilpush.apple.com/x'],
    ['an internal address', 'https://169.254.169.254/latest'],
    ['http', 'http://fcm.googleapis.com/fcm/send/abc'],
    ['a port', 'https://fcm.googleapis.com:8443/fcm/send/abc'],
    ['credentials', 'https://fcm.googleapis.com@attacker.example/x'],
    ['not a URL', 'nope'],
  ])('rejects %s', (_label, endpoint) => {
    expect(isKnownPushServiceEndpoint(endpoint)).toBe(false);
  });
});

describe('PushDeviceSchema', () => {
  const keys = { p256dh: 'p', auth: 'a' };

  it('accepts a web subscription on a push service', () => {
    expect(PushDeviceSchema.safeParse({ kind: 'web', token: 'https://fcm.googleapis.com/fcm/send/abc', keys }).success).toBe(true);
  });

  it('rejects a web subscription on any other https host', () => {
    expect(PushDeviceSchema.safeParse({ kind: 'web', token: 'https://attacker.example/hook', keys }).success).toBe(false);
  });
});
