// @vox-pop/web-auth is consumed via subpath imports (e.g.
// `@vox-pop/web-auth/components/auth/auth-adapter-scope`,
// `@vox-pop/web-auth/lib/firebase/client`,
// `@vox-pop/web-auth/lib/auth/firebase-adapter`) so the heavier Firebase
// surfaces are only pulled in by the routes that actually need them — keeping
// anonymous profile pages free of the OTP/Firebase bundle (spec bundle rule).
//
// This root entry re-exports the dependency-light phone formatter + HTTP OTP adapter.
export * from './lib/phone-format';
export * from './lib/auth/http-otp-adapter';
