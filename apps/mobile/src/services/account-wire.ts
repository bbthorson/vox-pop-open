import { z } from 'zod';

/**
 * Account wire shapes — the pure half of `account.ts`.
 *
 * Split for the same reason as `voicemail-wire.ts` / `prompt-wire.ts`: the
 * service module imports `apiClient`, and the parsing is what is worth asserting
 * on. **The original reason is gone** — `apiClient` used to reach a native
 * auth SDK, which vitest cannot load (no React Native
 * transform, see vitest.config.ts), so the split was the only way to test any of
 * this. Identity phase 4 put the bearer in `auth/session-store`, whose one
 * native dependency is a mockable key-value API, so `apiClient` is now directly
 * testable (`lib/api-client.test.ts`). The split stays because a narrow schema
 * module is still the right shape, not because it is forced.
 *
 * Only the organizations list needs a shape. The other two calls this screen
 * makes — `POST /atproto/disconnect` and `POST /users/me/delete` — both answer
 * `data: null`, so there is nothing to parse and nothing to mirror.
 */

/**
 * One item of `GET /api/v1/organizations`, mirroring `OrganizationView` in
 * `@vox-pop/shared`.
 *
 * Mirrored rather than imported, matching the other wire modules: the shared
 * view carries the full `OrganizationRecord` — billing, Stripe ids,
 * domain-verification tokens, a `createdAt` that `TimestampSchema` accepts in
 * four possible encodings — and this screen renders four of those fields. A
 * narrow schema means a change to the billing half of that record cannot break
 * a membership list that never read it.
 */
export const OrganizationWireSchema = z.object({
    record: z.object({
        id: z.string(),
        name: z.string(),
        slug: z.string(),
        avatarUrl: z.string().nullable().optional(),
    }),
    /**
     * Absent when the BFF could not resolve the viewer's membership row. Web
     * falls back to `'member'` for the same field; keeping the fallback
     * identical is what stops the two clients from labelling one membership
     * differently.
     */
    currentUserRole: z.enum(['owner', 'admin', 'member']).optional(),
});
export type OrganizationWire = z.infer<typeof OrganizationWireSchema>;

/** The endpoint answers a bare array — no pagination envelope. */
export const OrganizationListSchema = z.array(OrganizationWireSchema);

/** The flattened shape the membership rows render, so no UI reaches through `record.`. */
export interface OrganizationItem {
    id: string;
    name: string;
    slug: string;
    role: 'owner' | 'admin' | 'member';
    avatarUrl: string | null;
}

/** Project one organization onto its render shape. Mirrors apps/web's `orgOptions` map. */
export function toOrganizationItem(wire: OrganizationWire): OrganizationItem {
    return {
        id: wire.record.id,
        name: wire.record.name,
        slug: wire.record.slug,
        role: wire.currentUserRole ?? 'member',
        avatarUrl: wire.record.avatarUrl ?? null,
    };
}

export function toOrganizationItems(list: readonly OrganizationWire[]): OrganizationItem[] {
    return list.map(toOrganizationItem);
}

/** One item of `GET /api/v1/organizations/invites/mine`. */
export const OrgInviteWireSchema = z.object({
    record: z.object({
        id: z.string(),
        orgId: z.string(),
        role: z.enum(['admin', 'member']),
    }),
    orgName: z.string(),
    inviterName: z.string().optional(),
});
export type OrgInviteWire = z.infer<typeof OrgInviteWireSchema>;

export const OrgInviteListSchema = z.array(OrgInviteWireSchema);

export interface OrgInviteItem {
    id: string;
    orgId: string;
    orgName: string;
    role: 'admin' | 'member';
    inviterName: string | null;
}

export function toOrgInviteItems(list: readonly OrgInviteWire[]): OrgInviteItem[] {
    return list.map((wire) => ({
        id: wire.record.id,
        orgId: wire.record.orgId,
        orgName: wire.orgName,
        role: wire.record.role,
        inviterName: wire.inviterName ?? null,
    }));
}
