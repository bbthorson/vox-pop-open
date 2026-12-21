// @vitest-environment node
import { describe, it, expect } from 'vitest';
import type { HandleResolution, PromptView } from 'shared/types/views';
import {
    canonicalHandle,
    decodeSegment,
    handleKey,
    isCanonicalSegment,
    isPlausibleHandle,
    isPlausiblePromptId,
    promptBelongsTo,
} from './public-routes';

function userResolution(id: string, handle?: string): HandleResolution {
    return { type: 'user', profile: { id, handle } };
}

function orgResolution(slug: string, groupHandle?: string): HandleResolution {
    return {
        type: 'org',
        org: {
            id: `at://org/${slug}`,
            record: { id: 'org-1', name: 'An Org', slug },
            ...(groupHandle ? { groupHandle } : {}),
        },
    } as unknown as HandleResolution;
}

function prompt(authorId: string, organization?: { id: string; name: string; slug: string }): PromptView {
    return { record: { id: 'p1', authorId }, ...(organization ? { organization } : {}) } as unknown as PromptView;
}

describe('promptBelongsTo', () => {
    it('accepts the author', () => {
        expect(promptBelongsTo(userResolution('u1'), prompt('u1'))).toBe(true);
    });

    it("refuses someone else's prompt under a handle", () => {
        // The case oEmbed missed: the page 404'd, the unfurl credited the
        // wrong person.
        expect(promptBelongsTo(userResolution('u2'), prompt('u1'))).toBe(false);
    });

    it('accepts prompts belonging to the org and refuses others', () => {
        expect(
            promptBelongsTo(orgResolution('acme'), prompt('u1', { id: 'org-1', name: 'Acme', slug: 'acme' })),
        ).toBe(true);
        expect(
            promptBelongsTo(orgResolution('acme'), prompt('u1', { id: 'org-2', name: 'Other', slug: 'other' })),
        ).toBe(false);
        expect(promptBelongsTo(orgResolution('acme'), prompt('u1'))).toBe(false);
    });
});

describe('canonical handles', () => {
    it('uses the stored handle over the requested one', () => {
        expect(canonicalHandle(userResolution('u1', 'alice'), 'ALICE')).toBe('alice');
        expect(canonicalHandle(userResolution('u1'), 'alice')).toBe('alice');
        expect(canonicalHandle(orgResolution('acme'), 'Acme')).toBe('acme');
        expect(canonicalHandle(orgResolution('acme', 'acme.orgs.voxpop.audio'), 'acme')).toBe(
            'acme.orgs.voxpop.audio',
        );
    });

    it('normalizes a raw segment into a lookup key', () => {
        expect(handleKey('@Alice')).toBe('alice');
        expect(handleKey('%40Alice')).toBe('alice');
        expect(handleKey('alice')).toBe('alice');
    });

    it('accepts only the exact `@handle` form as canonical', () => {
        expect(isCanonicalSegment('@alice', 'alice')).toBe(true);
        expect(isCanonicalSegment('%40alice', 'alice')).toBe(true);
        // These each used to answer 200 and declare themselves canonical.
        expect(isCanonicalSegment('alice', 'alice')).toBe(false);
        expect(isCanonicalSegment('@Alice', 'alice')).toBe(false);
    });

    it('survives a malformed escape', () => {
        expect(decodeSegment('%')).toBe('%');
        expect(handleKey('@Al%')).toBe('al%');
    });
});

describe('syntactic route guards (scanner probe filter)', () => {
    it('accepts valid user handles and org slugs, and rejects dotfiles / file extensions', () => {
        expect(isPlausibleHandle('brad')).toBe(true);
        expect(isPlausibleHandle('user_123')).toBe(true);
        expect(isPlausibleHandle('my-podcast-network')).toBe(true);

        expect(isPlausibleHandle('.env')).toBe(false);
        expect(isPlausibleHandle('wp-login.php')).toBe(false);
        expect(isPlausibleHandle('ab')).toBe(false);
        expect(isPlausibleHandle('al%')).toBe(false);
        expect(isPlausibleHandle('')).toBe(false);
    });

    it('accepts atproto handles and DIDs, and still turns away scanner filenames', () => {
        expect(isPlausibleHandle('alice.bsky.social')).toBe(true);
        expect(isPlausibleHandle('voxpop.audio')).toBe(true);
        expect(isPlausibleHandle('my-show.example.co.uk')).toBe(true);
        expect(isPlausibleHandle('did:plc:ewvi7nxzyoun6zhxrhs64oiz')).toBe(true);
        expect(isPlausibleHandle('did:web:alice.example.com')).toBe(true);

        expect(isPlausibleHandle('config.json')).toBe(false);
        expect(isPlausibleHandle('backup.sql')).toBe(false);
        expect(isPlausibleHandle('alice..bsky.social')).toBe(false);
        expect(isPlausibleHandle('alice.bsky.social.')).toBe(false);
        expect(isPlausibleHandle('-alice.bsky.social')).toBe(false);
        expect(isPlausibleHandle('alice.123')).toBe(false);
        expect(isPlausibleHandle('did:plc:short')).toBe(false);
        expect(isPlausibleHandle('did:key:z6Mk')).toBe(false);
    });

    it('accepts valid prompt ids and rejects dotfiles / scanner filenames', () => {
        expect(isPlausiblePromptId('3mi5a5dynk2n3')).toBe(true);
        expect(isPlausiblePromptId('prompt_abc-123')).toBe(true);

        expect(isPlausiblePromptId('.env')).toBe(false);
        expect(isPlausiblePromptId('install.php')).toBe(false);
        expect(isPlausiblePromptId('config.json')).toBe(false);
        expect(isPlausiblePromptId('')).toBe(false);
    });
});
