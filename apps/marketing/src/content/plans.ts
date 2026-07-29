/**
 * Canonical plan/tier definitions for Vox Pop.
 *
 * This is the single source of truth for feature matrices, pricing,
 * and tier descriptions. Marketing pages, dashboard upgrade CTAs,
 * and Settings all pull from here.
 *
 * Two tracks:
 * - Individual: free → creator_pro
 * - Organization: business → enterprise (all orgs are paid)
 */

import { APP_CONFIG } from '@/config/app';

export type PlanId = 'free' | 'creator_pro' | 'business' | 'enterprise';
export type PlanTrack = 'individual' | 'organization';

export interface PlanFeature {
    /** Short label shown in feature lists */
    label: string;
    /** Optional tooltip or expanded description */
    description?: string;
    /** Whether this feature is included in the plan */
    included: boolean;
    /** Show as "coming soon" instead of included */
    comingSoon?: boolean;
}

export interface Plan {
    id: PlanId;
    track: PlanTrack;
    name: string;
    tagline: string;
    /** Price display string (null = "Contact us") */
    price: string | null;
    /** Billing period label */
    period?: string;
    /** Whether this is the current default for new users */
    isCurrent?: boolean;
    /** Badge text (e.g. "BETA", "POPULAR") */
    badge?: string;
    /** CTA button text */
    cta: string;
    /** CTA link (null = disabled/coming soon) */
    ctaHref: string | null;
    /** Features included in this plan */
    features: PlanFeature[];
}

// ─── Feature labels (reusable across plans) ──────────────────────────

const f = (label: string, description?: string): Omit<PlanFeature, 'included'> => ({
    label,
    ...(description && { description }),
});

const FEATURES = {
    // Free tier
    unlimitedPrompts: f('Unlimited prompts & replies'),
    widgetEmbed: f('Website widget embed'),
    smsVerification: f('SMS verification'),
    basicCrm: f('Basic listener CRM'),
    audioPlayback: f('Audio playback & download'),
    publicProfile: f('Public profile page'),
    socialVideoShare: f('Share video clips to social'),

    // Creator Pro
    aiSummaries: f('AI response summaries', 'Automatic transcription and summarization of voice replies'),
    audioDenoising: f('Studio-quality audio denoising', 'Clean up background noise from listener recordings'),
    advancedAnalytics: f('Advanced analytics', 'Detailed engagement metrics and listener insights'),
    prioritySupport: f('Priority support'),
    customWidgetThemes: f('Custom widget themes', 'Match the widget to your brand colors and style'),
    atprotoIdentity: f('AT Protocol identity linking', 'Connect your Bluesky or AT Protocol handle to your Vox Pop account'),

    // Business (org)
    teamMembers: f('Team members', 'Add editors, moderators, and producers to your org'),
    sharedInbox: f('Shared inbox', 'Collaborative reply management across your team'),
    orgBranding: f('Organization branding', 'Custom logo, colors, and domain on your public pages'),
    rolePermissions: f('Role-based permissions', 'Control who can publish, moderate, and manage'),
    apiAccess: f('Public API access', 'Build custom integrations once the public Vox Pop API ships'),

    // Creator Pro / Business
    advancedCrm: f('Advanced CRM & segmentation', 'Audience segments, engagement scoring, and export tools'),

    // Enterprise
    dedicatedTenant: f('Dedicated infrastructure', 'Isolated database and storage for your organization'),
    domainVerification: f('Custom domain & DNS', 'Serve your Vox Pop pages from your own domain'),
    adIntegrations: f('Ad network integration', 'Upload listener data to Meta, Google, and other ad platforms'),
    ssoSaml: f('SSO / SAML', 'Single sign-on for your team via your identity provider'),
    // NOTE: there is deliberately no `selfHosted` feature. Vox Pop is not open
    // source, so "run it on your own infrastructure" is not a thing we can sell.
    // `dedicatedTenant` (isolated DB + storage) is the real enterprise
    // deliverable and covers the need this used to claim. The open-source
    // project is Antiphony, the audio layer — not the Vox Pop apps.
    dedicatedSupport: f('Dedicated account manager'),
} as const;

// ─── Helper to build feature list ───────────────────────────────────

function included(feature: Omit<PlanFeature, 'included'>): PlanFeature {
    return { ...feature, included: true };
}

function comingSoon(feature: Omit<PlanFeature, 'included'>): PlanFeature {
    return { ...feature, included: false, comingSoon: true };
}

// ─── Plan definitions ───────────────────────────────────────────────

export const PLANS: Plan[] = [
    {
        id: 'free',
        track: 'individual',
        name: 'Free',
        tagline: 'Get started collecting listener voices',
        price: '$0',
        period: 'forever',
        isCurrent: true,
        badge: 'FREE',
        cta: 'Get Started',
        // App origin, not a bare path — this renders on the marketing apex,
        // where `/login` does not exist.
        ctaHref: `${APP_CONFIG.BASE_URL}/login`,
        features: [
            included(FEATURES.unlimitedPrompts),
            included(FEATURES.widgetEmbed),
            included(FEATURES.smsVerification),
            included(FEATURES.basicCrm),
            included(FEATURES.audioPlayback),
            included(FEATURES.publicProfile),
            included(FEATURES.socialVideoShare),
            comingSoon(FEATURES.atprotoIdentity),
        ],
    },
    {
        id: 'creator_pro',
        track: 'individual',
        name: 'Creator Pro',
        tagline: 'Professional tools for serious creators',
        price: null,
        badge: 'COMING SOON',
        cta: 'Coming Soon',
        ctaHref: null,
        features: [
            included(FEATURES.unlimitedPrompts),
            included(FEATURES.widgetEmbed),
            included(FEATURES.smsVerification),
            included(FEATURES.basicCrm),
            included(FEATURES.audioPlayback),
            included(FEATURES.publicProfile),
            included(FEATURES.socialVideoShare),
            comingSoon(FEATURES.atprotoIdentity),
            comingSoon(FEATURES.advancedCrm),
            comingSoon(FEATURES.aiSummaries),
            comingSoon(FEATURES.audioDenoising),
            comingSoon(FEATURES.advancedAnalytics),
            comingSoon(FEATURES.customWidgetThemes),
            comingSoon(FEATURES.prioritySupport),
        ],
    },
    {
        id: 'business',
        track: 'organization',
        name: 'Business',
        tagline: 'For teams and podcast networks',
        price: null,
        badge: 'COMING SOON',
        cta: 'Contact Sales',
        ctaHref: null,
        features: [
            included(FEATURES.unlimitedPrompts),
            included(FEATURES.widgetEmbed),
            included(FEATURES.smsVerification),
            included(FEATURES.basicCrm),
            included(FEATURES.audioPlayback),
            included(FEATURES.publicProfile),
            included(FEATURES.socialVideoShare),
            comingSoon(FEATURES.atprotoIdentity),
            comingSoon(FEATURES.advancedCrm),
            comingSoon(FEATURES.aiSummaries),
            comingSoon(FEATURES.audioDenoising),
            comingSoon(FEATURES.advancedAnalytics),
            comingSoon(FEATURES.customWidgetThemes),
            comingSoon(FEATURES.adIntegrations),
            comingSoon(FEATURES.teamMembers),
            comingSoon(FEATURES.sharedInbox),
            comingSoon(FEATURES.orgBranding),
            comingSoon(FEATURES.rolePermissions),
            comingSoon(FEATURES.apiAccess),
            comingSoon(FEATURES.prioritySupport),
        ],
    },
    {
        id: 'enterprise',
        track: 'organization',
        name: 'Enterprise',
        tagline: 'Dedicated infrastructure for large networks',
        price: null,
        cta: 'Contact Sales',
        ctaHref: null,
        features: [
            included(FEATURES.unlimitedPrompts),
            included(FEATURES.widgetEmbed),
            included(FEATURES.smsVerification),
            included(FEATURES.basicCrm),
            included(FEATURES.audioPlayback),
            included(FEATURES.publicProfile),
            included(FEATURES.socialVideoShare),
            comingSoon(FEATURES.atprotoIdentity),
            comingSoon(FEATURES.advancedCrm),
            comingSoon(FEATURES.aiSummaries),
            comingSoon(FEATURES.audioDenoising),
            comingSoon(FEATURES.advancedAnalytics),
            comingSoon(FEATURES.customWidgetThemes),
            comingSoon(FEATURES.teamMembers),
            comingSoon(FEATURES.sharedInbox),
            comingSoon(FEATURES.orgBranding),
            comingSoon(FEATURES.rolePermissions),
            comingSoon(FEATURES.apiAccess),
            comingSoon(FEATURES.dedicatedTenant),
            comingSoon(FEATURES.domainVerification),
            comingSoon(FEATURES.adIntegrations),
            comingSoon(FEATURES.ssoSaml),
            comingSoon(FEATURES.dedicatedSupport),
        ],
    },
];

// ─── Convenience getters ────────────────────────────────────────────

export function getPlan(id: PlanId): Plan {
    const plan = PLANS.find(p => p.id === id);
    if (!plan) throw new Error(`Unknown plan: ${id}`);
    return plan;
}

export function getIndividualPlans(): Plan[] {
    return PLANS.filter(p => p.track === 'individual');
}

export function getOrgPlans(): Plan[] {
    return PLANS.filter(p => p.track === 'organization');
}

/** Features that differentiate a plan from the free tier */
export function getUpgradeFeatures(id: PlanId): PlanFeature[] {
    const free = getPlan('free');
    const plan = getPlan(id);
    const freeLabels = new Set(free.features.map(f => f.label));
    return plan.features.filter(f => !freeLabels.has(f.label));
}
