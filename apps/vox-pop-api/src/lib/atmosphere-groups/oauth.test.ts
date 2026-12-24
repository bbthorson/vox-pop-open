import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from '../../adapters/outbound/postgres/testing/harness.js';
import { ATGRP_DIALECT, getGroupHostDialect } from './dialect.js';

const harness = await createPgHarness();
vi.mock('../neon.js', () => harness.neonModule());

const orgGroups = await import('../../adapters/outbound/postgres/organization-groups.js');
const oauth = await import('./oauth.js');

const TEST_SECRET = 'a'.repeat(48);

async function makeEs256Jwk(): Promise<Record<string, unknown>> {
    const pair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
    );
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    return { ...jwk, kid: 'test-key-1', alg: 'ES256', use: 'sig' };
}

beforeEach(async () => {
    await harness.reset();
    await harness.db.query(
        `INSERT INTO organizations (id, name, slug, owner_id, tier, created_at)
         VALUES ('org-1', 'Acme Radio', 'acme', 'user-1', 'free', now())`,
    );
});

afterEach(() => {
    vi.unstubAllEnvs();
});

afterAll(() => harness.close());

describe('Atmosphere Groups dialect adapter', () => {
    it('defines standard org.atgrp spaces, records, methods, and group session scope', () => {
        const d = getGroupHostDialect('org.atgrp');
        expect(d).toBe(ATGRP_DIALECT);
        expect(d.spaces.meta).toBe('org.atgrp.meta');
        expect(d.spaces.members).toBe('org.atgrp.members');
        expect(d.groupSessionScope).toContain('atproto');
        expect(d.groupSessionScope).toContain('repo:dev.antiphony.audio.post');
        expect(d.groupSessionScope).toContain('space:audio.voxpop.space.replies');
    });

    it('builds reply-space policy granting admin write-as-group and member read', () => {
        const policy = ATGRP_DIALECT.buildReplySpacePolicy();
        expect(policy).toMatchObject({
            $type: 'org.atgrp.policy',
            unlisted: true,
            publicRead: false,
        });
        const grants = policy.grants as Array<Record<string, unknown>>;
        expect(grants).toHaveLength(2);
        expect(grants[0]).toMatchObject({ role: 'admin', read: true, write: false });
        expect(grants[0]!.permissions).toEqual([
            'space:audio.voxpop.space.replies?collection=dev.antiphony.audio.post&action=create&action=update&action=delete',
        ]);
        expect(grants[1]).toEqual({ role: 'member', read: true, write: false });
    });
});

describe('Group OAuth client configuration and metadata', () => {
    it('reports unconfigured when ATPROTO_GROUP_OAUTH_SECRET is missing or short', () => {
        vi.stubEnv('ATPROTO_GROUP_OAUTH_SECRET', '');
        expect(oauth.groupOAuthHealth().configured).toBe(false);
        expect(oauth.getGroupOAuthClient()).toBeNull();

        vi.stubEnv('ATPROTO_GROUP_OAUTH_SECRET', 'too-short');
        expect(oauth.groupOAuthHealth().configured).toBe(false);
        expect(oauth.getGroupOAuthClient()).toBeNull();
    });

    it('normalizes allowed group hosts and rejects insecure non-localhost origins', () => {
        vi.stubEnv('ATPROTO_GROUP_HOST_URL', 'https://groups.voxpop.audio/');
        vi.stubEnv(
            'ATPROTO_GROUP_HOST_ALLOWLIST',
            'http://localhost:3100/, http://insecure.example.com, https://alt.groups.example/path',
        );
        expect(oauth.getDefaultGroupHostUrl()).toBe('https://groups.voxpop.audio');
        expect(oauth.getAllowedGroupHosts()).toEqual([
            'https://groups.voxpop.audio',
            'http://localhost:3100',
            'https://alt.groups.example',
        ]);
    });

    it('serves confidential client metadata and JWKS when private keys are configured', async () => {
        const jwk = await makeEs256Jwk();
        vi.stubEnv('ATPROTO_GROUP_OAUTH_SECRET', TEST_SECRET);
        vi.stubEnv('ATPROTO_GROUP_OAUTH_PRIVATE_KEYS', JSON.stringify([jwk]));

        expect(oauth.groupOAuthHealth()).toMatchObject({
            configured: true,
            confidential: true,
        });

        const client = oauth.getGroupOAuthClient({ origin: 'https://api.voxpop.audio' });
        expect(client).not.toBeNull();

        const metaRes = await client!.handle(
            new Request('https://api.voxpop.audio/api/v1/group-oauth/client-metadata.json'),
        );
        expect(metaRes?.status).toBe(200);
        const meta = (await metaRes!.json()) as Record<string, unknown>;
        expect(meta.client_id).toBe('https://api.voxpop.audio/api/v1/group-oauth/client-metadata.json');
        expect(meta.token_endpoint_auth_method).toBe('private_key_jwt');
        expect(meta.jwks_uri).toBe('https://api.voxpop.audio/api/v1/group-oauth/jwks.json');
        expect(meta.scope).toBe(ATGRP_DIALECT.groupSessionScope);

        const jwksRes = await client!.handle(
            new Request('https://api.voxpop.audio/api/v1/group-oauth/jwks.json'),
        );
        expect(jwksRes?.status).toBe(200);
        const jwks = (await jwksRes!.json()) as { keys: Array<Record<string, unknown>> };
        expect(jwks.keys).toHaveLength(1);
        expect(jwks.keys[0]?.kid).toBe('test-key-1');
        expect(jwks.keys[0]?.d).toBeUndefined();
    });
});

describe('where the OAuth library keeps a group session', () => {
    it('is the key we look for and delete', async () => {
        vi.stubEnv('ATPROTO_GROUP_OAUTH_SECRET', TEST_SECRET);
        const reads: string[] = [];
        const store = {
            get: async (key: string) => {
                reads.push(key);
                return undefined;
            },
            set: async () => undefined,
            delete: async () => undefined,
        };

        await oauth.getGroupOAuthClient({ origin: 'https://api.voxpop.audio', store })!.restore('did:plc:abcdefghijklmnopqrstuvwx');
        const [libraryKey] = reads;
        await oauth.hasStoredGroupSession('did:plc:abcdefghijklmnopqrstuvwx', store);

        expect(libraryKey).toBeDefined();
        expect(reads.at(-1)).toBe(libraryKey);
        expect(reads.length).toBeGreaterThan(1);
    });
});

describe('Group OAuth start tokens and organization_groups persistence', () => {
    it('stores and consumes a single-use start token in atproto_group_oauth', async () => {
        const token = await oauth.createGroupOAuthStartToken({
            target: { kind: 'server', server: 'https://groups.voxpop.audio' },
            prompt: 'create',
            context: {
                orgId: 'org-1',
                orgSlug: 'acme',
                mode: 'create',
                authorizedByUserId: 'user-1',
                authorizedByDid: 'did:plc:admin1',
                requestedHostUrl: 'https://groups.voxpop.audio',
            },
        });

        const first = await oauth.consumeGroupOAuthStartToken(token);
        expect(first).not.toBeNull();
        expect(first?.context.orgId).toBe('org-1');
        expect(first?.prompt).toBe('create');

        // Single-use: second consume returns null
        const second = await oauth.consumeGroupOAuthStartToken(token);
        expect(second).toBeNull();
    });

    it('persists org group links, records 403/401 write errors, and deletes cleanly', async () => {
        const created = await orgGroups.upsertOrgGroup({
            orgId: 'org-1',
            groupDid: 'did:plc:group123',
            groupHandle: 'acme.groups.example',
            groupHostUrl: 'https://groups.voxpop.audio',
            authorizedByUserId: 'user-1',
            authorizedByDid: 'did:plc:admin1',
            grantedScope: ATGRP_DIALECT.groupSessionScope,
        });
        expect(created.groupDid).toBe('did:plc:group123');
        expect(created.sessionStatus).toBe('active');

        const byDid = await orgGroups.getOrgGroupByDid('did:plc:group123');
        expect(byDid?.orgId).toBe('org-1');

        const demoted = await oauth.recordGroupWriteError('org-1', 403, 'Approving admin lost role');
        expect(demoted?.sessionStatus).toBe('needs_reauth');
        expect(demoted?.sessionError).toBe('Approving admin lost role');

        const removed = await oauth.recordGroupWriteError('org-1', 401, 'invalid_token');
        expect(removed?.sessionStatus).toBe('revoked');

        expect(oauth.classifyGroupWriteError(500)).toBeNull();

        expect(await orgGroups.deleteOrgGroup('org-1')).toBe(true);
        expect(await orgGroups.getOrgGroup('org-1')).toBeNull();
    });
});
