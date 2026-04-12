import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { organizationService } from '@/services/organizations';
import { z } from 'zod';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { hydrationService } from '@/services/hydration';

export const dynamic = 'force-dynamic';

const CreateOrgSchema = z.object({
    name: z.string().min(3).max(50),
    slug: z.string().min(3).max(30).regex(/^[a-z0-9-]+$/),
    avatarUrl: z.string().url().optional(),
    rssFeedUrl: z.string().url().optional(),
    websiteUrl: z.string().url().optional(),
    description: z.string().optional(),
});

/**
 * POST /api/organizations
 * Creates a new organization.
 */
export const POST = protectedRoute(async (req, { uid }) => {
    // 1. Parse Body
    const body = await req.json();
    const validation = CreateOrgSchema.safeParse(body);

    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid data', issues: validation.error.issues }, { status: 400 });
    }

    const data = validation.data;

    // 2. Check Slug Uniqueness (against both orgs and user handles)
    const existing = await organizationService.getOrganizationBySlug(data.slug);
    if (existing) {
        return NextResponse.json({ status: 'error', message: 'Handle already taken' }, { status: 409 });
    }

    // Cross-validate: ensure no user handle matches this slug
    const { getAdminDb } = await import('@/lib/firebase/admin');
    const handleDoc = await getAdminDb().collection('handles').doc(data.slug).get();
    if (handleDoc.exists) {
        return NextResponse.json({ status: 'error', message: 'Handle already taken' }, { status: 409 });
    }

    // 3. Create Organization
    const orgRecord = await organizationService.createOrganization(uid, data);

    const orgView = await hydrationService.hydrateOrganization(orgRecord, 'owner');

    // 4. Return Data
    return NextResponse.json({
        success: true,
        data: orgView
    });
}, { rateLimit: RATE_LIMITS.sensitive });
