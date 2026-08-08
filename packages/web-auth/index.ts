// @vox-pop/web-auth is consumed via subpath imports (e.g.
// `@vox-pop/web-auth/components/auth/auth-adapter-scope`,
// `@vox-pop/web-auth/lib/auth/session-token-adapter`) so that the one remaining
// Firebase surface — `lib/firebase/messaging-client`, which FCM cannot do
// without — is pulled in only by the routes that actually register for push.
//
// The Firebase *auth* subpaths this note used to list are gone: identity
// phase 2 moved apps/web onto the BFF-issued session token, and the client
// SDK's auth/firestore/storage barrel went with it.
//
// This root entry re-exports the dependency-light phone formatter + HTTP OTP adapter.
export * from './lib/phone-format';
export * from './lib/auth/http-otp-adapter';
