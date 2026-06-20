// @vox-pop/web-api is consumed via subpath imports (e.g.
// `@vox-pop/web-api/client`, `@vox-pop/web-api/server-proxy`,
// `@vox-pop/web-api/envelope`) so server-only modules (pino, jose, next/headers)
// never get pulled into a client bundle through a shared barrel.
//
// This root entry intentionally re-exports only browser-safe response-envelope
// helpers — the most broadly used, dependency-light surface.
export * from './envelope';
