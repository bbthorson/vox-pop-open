import { requireSession } from '@/lib/auth/require-session';
import { requireProfile } from '@/lib/auth/require-profile';
import FocusCard from '@/components/layout/FocusCard';
import CreateOrgForm from '@/components/features/org/CreateOrgForm';

export default async function NewOrganizationPage() {
    await requireSession();
    await requireProfile();

    return (
        <FocusCard size="compact">
            <CreateOrgForm />
        </FocusCard>
    );
}
