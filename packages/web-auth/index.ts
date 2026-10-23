// @vox-pop/web-auth is consumed via subpath imports (e.g.
// `@vox-pop/web-auth/components/auth/auth-adapter-scope`,
// `@vox-pop/web-auth/lib/auth/session-token-adapter`) so a route pulls in only
// the adapter it uses. There is no Firebase left in this package: identity moved
// onto the BFF-issued session token, and push moved to Web Push (apps/web owns
// that client: `apps/web/src/lib/push/web-push-client.ts`).
//
// This root entry re-exports the dependency-light phone formatter + HTTP OTP adapter.
export * from './lib/phone-format';
export * from './lib/auth/http-otp-adapter';
