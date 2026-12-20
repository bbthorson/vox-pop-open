import * as postgresRefreshTokens from '../../adapters/outbound/postgres/refresh-tokens.js';
import * as postgresApiKeys from '../../adapters/outbound/postgres/api-keys.js';
import * as postgresInboundWebhooks from '../../adapters/outbound/postgres/inbound-webhooks.js';
import * as postgresAtproto from '../../adapters/outbound/postgres/atproto-oauth-store.js';

// ===========================================================================
// Wave 3 — auth state (refresh tokens, AT Protocol OAuth/handoffs, API keys)
// ===========================================================================

export const createRefreshToken = (
    ...args: Parameters<typeof postgresRefreshTokens.createRefreshToken>
): ReturnType<typeof postgresRefreshTokens.createRefreshToken> =>
    postgresRefreshTokens.createRefreshToken(...args);

export const rotateRefreshToken = (
    token: string,
): ReturnType<typeof postgresRefreshTokens.rotateRefreshToken> =>
    postgresRefreshTokens.rotateRefreshToken(token);

export const revokeRefreshFamily = (familyId: string): Promise<void> =>
    postgresRefreshTokens.revokeRefreshFamily(familyId);

export const revokeRefreshTokenFamily = (token: string): Promise<void> =>
    postgresRefreshTokens.revokeRefreshTokenFamily(token);

/** Pure prefix check — no I/O. */
export const isRefreshToken = (token: string): boolean =>
    postgresRefreshTokens.isRefreshToken(token);

// --- the three atproto OAuth stores ----------------------------------------

export const readOAuthState = (
    key: string,
): ReturnType<typeof postgresAtproto.readOAuthState> =>
    postgresAtproto.readOAuthState(key);

export const writeOAuthState = (
    key: string,
    state: unknown,
    ttlSeconds?: number,
): Promise<void> => postgresAtproto.writeOAuthState(key, state, ttlSeconds);

export const deleteOAuthState = (key: string): Promise<void> =>
    postgresAtproto.deleteOAuthState(key);

export const consumeOAuthState = (
    key: string,
): ReturnType<typeof postgresAtproto.consumeOAuthState> =>
    postgresAtproto.consumeOAuthState(key);

export const deleteOAuthSessionForDid = (did: string): Promise<void> =>
    postgresAtproto.deleteOAuthSessionForDid(did);

export const writeHandoffCode = (
    ...args: Parameters<typeof postgresAtproto.writeHandoffCode>
): Promise<void> => postgresAtproto.writeHandoffCode(...args);

export const consumeHandoffCode = (
    code: string,
    verifier: string,
): ReturnType<typeof postgresAtproto.consumeHandoffCode> =>
    postgresAtproto.consumeHandoffCode(code, verifier);

export const writeResponderHandoff = (
    ...args: Parameters<typeof postgresAtproto.writeResponderHandoff>
): Promise<void> => postgresAtproto.writeResponderHandoff(...args);

export const consumeResponderHandoff = (
    code: string,
    verifier: string,
): ReturnType<typeof postgresAtproto.consumeResponderHandoff> =>
    postgresAtproto.consumeResponderHandoff(code, verifier);

export type { OAuthStateLookup } from '../../adapters/outbound/postgres/atproto-oauth-store.js';
export type { HandoffEntry } from '../../adapters/outbound/postgres/atproto-oauth-store.js';
export type {
    IssuedRefreshToken,
    RotateResult,
} from '../../adapters/outbound/postgres/refresh-tokens.js';

// ===========================================================================
// Personal API keys (`migrations/0012_api_keys.sql`)
// ===========================================================================

export const createApiKey = (
    ...args: Parameters<typeof postgresApiKeys.createApiKey>
): ReturnType<typeof postgresApiKeys.createApiKey> => postgresApiKeys.createApiKey(...args);

export const listApiKeys = (uid: string): ReturnType<typeof postgresApiKeys.listApiKeys> =>
    postgresApiKeys.listApiKeys(uid);

export const revokeApiKey = (uid: string, id: string): Promise<boolean> => postgresApiKeys.revokeApiKey(uid, id);

export const redeemApiKey = (key: string): ReturnType<typeof postgresApiKeys.redeemApiKey> =>
    postgresApiKeys.redeemApiKey(key);

export type { ApiKeySummary } from '../../adapters/outbound/postgres/api-keys.js';

// ===========================================================================
// Inbound audio webhooks (`migrations/0021_inbound_webhooks.sql`)
// ===========================================================================

export const createInboundWebhook = (
    ...args: Parameters<typeof postgresInboundWebhooks.createInboundWebhook>
): ReturnType<typeof postgresInboundWebhooks.createInboundWebhook> =>
    postgresInboundWebhooks.createInboundWebhook(...args);

export const listInboundWebhooks = (
    uid: string,
): ReturnType<typeof postgresInboundWebhooks.listInboundWebhooks> =>
    postgresInboundWebhooks.listInboundWebhooks(uid);

export const updateInboundWebhook = (
    ...args: Parameters<typeof postgresInboundWebhooks.updateInboundWebhook>
): ReturnType<typeof postgresInboundWebhooks.updateInboundWebhook> =>
    postgresInboundWebhooks.updateInboundWebhook(...args);

export const revokeInboundWebhook = (uid: string, id: string): Promise<boolean> =>
    postgresInboundWebhooks.revokeInboundWebhook(uid, id);

export const verifyInboundWebhook = (
    id: string,
    token: string,
): ReturnType<typeof postgresInboundWebhooks.verifyInboundWebhook> =>
    postgresInboundWebhooks.verifyInboundWebhook(id, token);

export type {
    InboundWebhookSummary,
    VerifiedInboundWebhook,
} from '../../adapters/outbound/postgres/inbound-webhooks.js';
