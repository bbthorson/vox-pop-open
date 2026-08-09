import { describe, expect, it } from 'vitest';
import {
    OrganizationListSchema,
    toOrganizationItem,
    toOrganizationItems,
    type OrganizationWire,
} from './account-wire';

function org(over: Partial<OrganizationWire['record']> = {}, role?: OrganizationWire['currentUserRole']) {
    return {
        record: { id: 'org-1', name: 'Acme', slug: 'acme', ...over },
        ...(role ? { currentUserRole: role } : {}),
    };
}

describe('OrganizationListSchema', () => {
    it('parses the list payload', () => {
        const parsed = OrganizationListSchema.parse([org({}, 'owner')]);
        expect(parsed).toHaveLength(1);
        expect(parsed[0].record.slug).toBe('acme');
        expect(parsed[0].currentUserRole).toBe('owner');
    });

    it('ignores the rest of the organization record', () => {
        // The BFF returns the full `OrganizationRecord` — billing email, Stripe
        // ids, domain-verification tokens, a Firestore `createdAt` in any of
        // four encodings. None of it reaches this screen, and a change to it
        // must not break a membership list that never read it.
        const parsed = OrganizationListSchema.parse([
            {
                record: {
                    id: 'org-1',
                    name: 'Acme',
                    slug: 'acme',
                    ownerId: 'user-9',
                    createdAt: { _seconds: 1, _nanoseconds: 0 },
                    billingEmail: 'billing@acme.test',
                    stripeCustomerId: 'cus_123',
                    tier: 'business',
                },
                memberCount: 12,
                currentUserRole: 'admin',
            },
        ]);
        expect(toOrganizationItems(parsed)).toEqual([
            { id: 'org-1', name: 'Acme', slug: 'acme', role: 'admin', avatarUrl: null },
        ]);
    });

    it('accepts an empty list — belonging to no organization is not a fault', () => {
        expect(OrganizationListSchema.parse([])).toEqual([]);
    });

    it('rejects an item missing the fields the rows render', () => {
        expect(() => OrganizationListSchema.parse([{ record: { id: 'org-1', name: 'Acme' } }])).toThrow();
    });
});

describe('toOrganizationItem', () => {
    it('flattens the record so the UI never reaches through `record.`', () => {
        expect(
            toOrganizationItem(
                OrganizationListSchema.parse([org({ avatarUrl: 'https://cdn.test/a.png' }, 'owner')])[0],
            ),
        ).toEqual({
            id: 'org-1',
            name: 'Acme',
            slug: 'acme',
            role: 'owner',
            avatarUrl: 'https://cdn.test/a.png',
        });
    });

    it("falls back to 'member' when the BFF omits the role, matching apps/web", () => {
        expect(toOrganizationItem(OrganizationListSchema.parse([org()])[0]).role).toBe('member');
    });

    it('normalizes a missing avatar to null rather than undefined', () => {
        // `Avatar` takes `uri?: string | null` and falls back to initials on
        // either — but the item type promises `string | null`, so the
        // projection is where the two encodings collapse into one.
        expect(toOrganizationItem(OrganizationListSchema.parse([org()])[0]).avatarUrl).toBeNull();
    });
});
