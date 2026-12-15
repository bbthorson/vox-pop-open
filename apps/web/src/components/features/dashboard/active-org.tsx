'use client';

import { createContext, useContext, type ReactNode } from 'react';

/**
 * The organization the dashboard is showing, or null for the viewer's own
 * (personal) context.
 *
 * It comes from the URL (`?org=<id>`), validated in `(dashboard)/page.tsx`
 * against the viewer's memberships, and NOT from the session's `currentOrg`
 * claim: switching orgs never re-mints the session, so that claim does not
 * follow a switch. The BFF's org routes are path-scoped and membership-gated
 * on every request, so the URL is only a choice of view, never an authority.
 *
 * Switching is a hard navigation (`OrgContextSwitcher`), so every server-seeded
 * cache entry is rebuilt for the new context rather than patched.
 */
const ActiveOrgContext = createContext<string | null>(null);
/**
 * The viewer's role in the active org, for what the dashboard offers: owners
 * and admins manage any org prompt (`specs/organizations.md` § 3). Display
 * only; the BFF re-checks the role on every write.
 */
const ActiveOrgRoleContext = createContext<string | null>(null);

export function ActiveOrgProvider({
    orgId,
    role = null,
    children,
}: {
    orgId: string | null;
    role?: string | null;
    children: ReactNode;
}) {
    return (
        <ActiveOrgContext.Provider value={orgId}>
            <ActiveOrgRoleContext.Provider value={orgId ? role : null}>{children}</ActiveOrgRoleContext.Provider>
        </ActiveOrgContext.Provider>
    );
}

/** True when the viewer is an owner or admin of the active org. */
export function useIsActiveOrgAdmin(): boolean {
    const role = useContext(ActiveOrgRoleContext);
    return role === 'owner' || role === 'admin';
}

/** The active org's id, or null in the personal context (and outside the dashboard). */
export function useActiveOrgId(): string | null {
    return useContext(ActiveOrgContext);
}

/** The BFF path, under `/api/v1`, listing the active context's prompts. */
export function promptListPath(orgId: string | null): string {
    return orgId ? `/organizations/${encodeURIComponent(orgId)}/prompts` : '/prompts';
}

/** The BFF path, under `/api/v1`, for a person's shared notes and tags in the active context. */
export function personNotesPath(orgId: string | null, targetUid: string): string {
    const person = encodeURIComponent(targetUid);
    return orgId ? `/organizations/${encodeURIComponent(orgId)}/people/${person}/notes` : `/people/${person}/notes`;
}

/** The BFF path, under `/api/v1`, for the active context's audience. */
export function peopleListPath(orgId: string | null): string {
    return orgId ? `/organizations/${encodeURIComponent(orgId)}/people` : '/people';
}

/** The BFF path, under `/api/v1`, to follow (`PUT`) or unfollow (`DELETE`) an org prompt. */
export function promptFollowPath(orgId: string, postId: string): string {
    return `/organizations/${encodeURIComponent(orgId)}/prompts/${encodeURIComponent(postId)}/follow`;
}
