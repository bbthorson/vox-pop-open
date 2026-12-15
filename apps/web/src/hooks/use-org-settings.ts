'use client';

import { z } from 'zod';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { useAuthedQuery } from './use-authed-query';

/**
 * An organization's own switches (`GET /organizations/{orgId}/settings`,
 * `specs/organizations.md` § 3). Any member reads them, so the app offers only
 * what the org allows; the BFF enforces them again on every write.
 */
const OrgSettingsSchema = z.object({ allowMemberUnlisting: z.boolean() });
export type OrgSettings = z.infer<typeof OrgSettingsSchema>;

export function orgSettingsKey(orgId: string | null) {
    return ['org-settings', orgId] as const;
}

export function useOrgSettings(orgId: string | null) {
    const authenticatedApi = useAuthenticatedApi();
    return useAuthedQuery({
        queryKey: orgSettingsKey(orgId),
        queryFn: async () =>
            OrgSettingsSchema.parse(
                await authenticatedApi.getData<unknown>(`/organizations/${encodeURIComponent(orgId ?? '')}/settings`),
            ),
        enabled: orgId !== null,
    });
}
