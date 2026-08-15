// @vox-pop/bff-client is consumed via subpath imports (e.g.
// `@vox-pop/bff-client/client`, `@vox-pop/bff-client/server-proxy`,
// `@vox-pop/bff-client/envelope`) so server-only modules (pino, jose, next/headers)
// never get pulled into a client bundle through a shared barrel.
//
// This root entry intentionally re-exports only browser-safe response-envelope
// helpers — the most broadly used, dependency-light surface.
export * from './envelope';
