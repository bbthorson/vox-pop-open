# Push without Firebase — decision record

**Status:** Shipped 2026-10-23. Replaces the FCM sender and the browser Firebase
messaging SDK.

## Decision

Notifications reach a user two ways, and neither goes through a Firebase SDK or a
Google service account held by this service:

| Surface | Transport | Registered as |
|---|---|---|
| `apps/mobile` | [Expo push service](https://docs.expo.dev/push-notifications/overview/) | `{ kind: 'expo', token: 'ExponentPushToken[…]' }` |
| `apps/web` (browsers) | Web Push with VAPID, sent straight to the browser vendor's push service | `{ kind: 'web', token: <endpoint>, keys: { p256dh, auth } }` |

Both register at `POST /api/v1/notifications/register-device`
(`apps/vox-pop-api/src/adapters/inbound/rest/notifications.ts`) and live in
`push_tokens` (`apps/vox-pop-api/migrations/0013_push_devices.sql`). The sender is
`apps/vox-pop-api/src/adapters/outbound/push/reply-notifications.ts`.

## Why

- The Worker used to mint a Google OAuth access token from a service-account key
  (`ADMIN_SERVICE_ACCOUNT_JSON`) to call FCM HTTP v1. That key was the last
  Google credential in the BFF.
- The browser shipped the Firebase JS SDK (and the CSP allowed `*.googleapis.com`
  and `www.gstatic.com`) for one feature.
- Expo already fronts FCM and APNs for the mobile app, with credentials stored on
  the Expo project.

## What did NOT go away

- **FCM still delivers on Android.** Expo's service uses it; `google-services.json`
  stays in the Android build and `expo-notifications` reads it.
- **`@block65/webcrypto-web-push`** is a dependency, because the usual Node
  `web-push` package speaks `node:https` and does not run on workerd.

## Behaviour changes

- **No in-page foreground toast on web.** The service worker always shows the
  notification. Safari (installed PWAs) revokes a subscription whose pushes are
  not shown, so "skip it when the page is focused" is not safe.
- **Pruning is narrower.** A device is deleted only on Expo `DeviceNotRegistered`
  or Web Push 404/410. Transport errors, rate limits and an unconfigured sender
  never prune.
- **Receipts are read hourly.** A device APNs or FCM rejects after Expo took
  the message only shows up in Expo's receipt. The sender stores each accepted
  ticket (`push_receipts`) and the hourly cron
  (`apps/vox-pop-api/src/lib/push-receipt-sweep.ts`) fetches receipts 15 minutes
  to 24 hours after the send, pruning on `DeviceNotRegistered`.
- **Existing registrations are dropped.** Native FCM tokens cannot be sent to by
  either transport; each device re-registers on its next app start / settings
  visit.

## Configuration

`vox-pop-api`: `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT` (vars), `VAPID_PRIVATE_KEY`
(secret), `EXPO_ACCESS_TOKEN` (optional secret). `GET /health` reports `webPush`
(`ok`, `hasPublicKey`, `hasPrivateKey`, `hasSubject`) without exposing key
material. `apps/web`: `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (the same public key); the
client verifies an existing `PushSubscription`'s `applicationServerKey` against
it and unsubscribes/resubscribes on mismatch. Generate the pair with
`apps/vox-pop-api/scripts/generate-vapid-keys.mjs`. Rotating it invalidates every
browser subscription.
