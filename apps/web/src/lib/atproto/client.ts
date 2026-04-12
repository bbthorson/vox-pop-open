import { NodeOAuthClient, type NodeSavedState, type NodeSavedStateStore, type NodeSavedSession, type NodeSavedSessionStore } from '@atproto/oauth-client-node';
import { getAdminDb } from '@/lib/firebase/admin';
import { APP_CONFIG } from '@/config/app';
import { FieldValue } from 'firebase-admin/firestore';

// =============================================================================
// Firestore-backed StateStore (survives serverless cold starts)
// =============================================================================

const STATES_COLLECTION = 'atproto_oauth_states';
const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

function createFirestoreStateStore(): NodeSavedStateStore {
    const db = getAdminDb();

    return {
        async get(key: string) {
            const doc = await db.collection(STATES_COLLECTION).doc(key).get();
            if (!doc.exists) return undefined;
            const data = doc.data();
            if (!data) return undefined;

            // Check TTL
            const createdAt = data.createdAt?.toMillis?.() ?? data.createdAt;
            if (createdAt && Date.now() - createdAt > STATE_TTL_MS) {
                await db.collection(STATES_COLLECTION).doc(key).delete();
                return undefined;
            }

            return data.state as NodeSavedState;
        },
        async set(key: string, value: NodeSavedState) {
            await db.collection(STATES_COLLECTION).doc(key).set({
                state: value,
                createdAt: FieldValue.serverTimestamp(),
            });
        },
        async del(key: string) {
            await db.collection(STATES_COLLECTION).doc(key).delete();
        },
    };
}

// =============================================================================
// In-memory SessionStore (we only need identity, not persistent PDS sessions)
// =============================================================================

const sessionMap = new Map<string, NodeSavedSession>();

function createInMemorySessionStore(): NodeSavedSessionStore {
    return {
        async get(key: string) {
            return sessionMap.get(key);
        },
        async set(key: string, value: NodeSavedSession) {
            sessionMap.set(key, value);
        },
        async del(key: string) {
            sessionMap.delete(key);
        },
    };
}

// =============================================================================
// OAuth Client singleton
// =============================================================================

let _client: NodeOAuthClient | null = null;

export function getAtprotoOAuthClient(): NodeOAuthClient {
    if (_client) return _client;

    const baseUrl = APP_CONFIG.BASE_URL;
    const isLocalDev = baseUrl.includes('localhost') || baseUrl.includes('127.0.0.1');

    const clientMetadata = isLocalDev
        ? {
            // Loopback client for local development
            // AT Protocol spec allows http://127.0.0.1 without hosted metadata
            client_name: APP_CONFIG.NAME,
            client_id: `http://localhost?redirect_uri=${encodeURIComponent('http://127.0.0.1:3000/api/v1/atproto/callback')}&scope=${encodeURIComponent('atproto')}`,
            client_uri: 'http://127.0.0.1:3000',
            redirect_uris: ['http://127.0.0.1:3000/api/v1/atproto/callback'] as [string],
            scope: 'atproto',
            grant_types: ['authorization_code'] as ['authorization_code'],
            response_types: ['code'] as ['code'],
            token_endpoint_auth_method: 'none' as const,
            application_type: 'web' as const,
            dpop_bound_access_tokens: true,
        }
        : {
            // Production: client_id is the URL where client metadata is hosted
            client_name: APP_CONFIG.NAME,
            client_id: `${baseUrl}/api/v1/atproto/client-metadata.json`,
            client_uri: baseUrl,
            redirect_uris: [`${baseUrl}/api/v1/atproto/callback`] as [string],
            scope: 'atproto',
            grant_types: ['authorization_code'] as ['authorization_code'],
            response_types: ['code'] as ['code'],
            token_endpoint_auth_method: 'none' as const,
            application_type: 'web' as const,
            dpop_bound_access_tokens: true,
        };

    _client = new NodeOAuthClient({
        clientMetadata,
        stateStore: createFirestoreStateStore(),
        sessionStore: createInMemorySessionStore(),
    });

    return _client;
}
