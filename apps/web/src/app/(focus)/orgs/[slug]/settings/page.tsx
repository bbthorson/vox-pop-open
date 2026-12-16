import { notFound } from 'next/navigation';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { requireSession } from '@/lib/auth/require-session';
import { requireProfile } from '@/lib/auth/require-profile';
import FocusCard from '@/components/layout/FocusCard';
import OrgSettingsClient from '@/components/features/org/OrgSettingsClient';

export default async function OrgSettingsPage({
    params,
}: {
    params: Promise<{ slug: string }>;
}) {
    const [{ slug }, { uid }] = await Promise.all([params, requireSession()]);
    const [, userOrgs] = await Promise.all([
        requireProfile(),
        serverProxy.organizations.getUserOrganizations(uid).catch(() => []),
    ]);

    const matched = userOrgs.find((o) => o.record.slug.toLowerCase() === slug.toLowerCase());
    if (!matched) {
        notFound();
    }

    return (
        <FocusCard size="compact">
            <OrgSettingsClient
                currentUserId={uid}
                org={{
                    id: matched.record.id,
                    name: matched.record.name,
                    slug: matched.record.slug,
                    description: matched.record.description,
                    websiteUrl: matched.record.websiteUrl ?? undefined,
                    avatarUrl: matched.record.avatarUrl ?? undefined,
                    role: (matched.currentUserRole as 'owner' | 'admin' | 'member') || 'member',
                }}
            />
        </FocusCard>
    );
}
