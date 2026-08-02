import { APP_CONFIG } from '@vox-pop/web-api/config/app';

export type PlanId = 'free' | 'creator_pro' | 'business' | 'enterprise';
export type PlanTrack = 'individual' | 'organization';

export interface PlanFeature {
    label: string;
    description?: string;
    included: boolean;
    comingSoon?: boolean;
}

export interface Plan {
    id: PlanId;
    track: PlanTrack;
    name: string;
    tagline: string;
    price: string | null;
    period?: string;
    isCurrent?: boolean;
    badge?: string;
    cta: string;
    ctaHref: string | null;
    features: PlanFeature[];
}

const f = (label: string, description?: string): Omit<PlanFeature, 'included'> => ({
    label,
    ...(description && { description }),
});

const FEATURES = {
    unlimitedPrompts: f('Unlimited prompts & replies'),
    widgetEmbed: f('Website widget embed'),
    smsVerification: f('SMS verification'),
    basicCrm: f('Basic listener CRM'),
    audioPlayback: f('Audio playback & download'),
    publicProfile: f('Public profile page'),
    socialVideoShare: f('Share video clips to social'),
    aiSummaries: f('AI response summaries', 'Automatic transcription and summarization of voice replies'),
    audioDenoising: f('Studio-quality audio denoising', 'Clean up background noise from listener recordings'),
    advancedAnalytics: f('Advanced analytics', 'Detailed engagement metrics and listener insights'),
    prioritySupport: f('Priority support'),
    customWidgetThemes: f('Custom widget themes', 'Match the widget to your brand colors and style'),
    atprotoIdentity: f('AT Protocol identity linking', 'Connect your Bluesky or AT Protocol handle to your Vox Pop account'),
    teamMembers: f('Team members', 'Add editors, moderators, and producers to your org'),
    sharedInbox: f('Shared inbox', 'Collaborative reply management across your team'),
    orgBranding: f('Organization branding', 'Custom logo, colors, and domain on your public pages'),
    rolePermissions: f('Role-based permissions', 'Control who can publish, moderate, and manage'),
    apiAccess: f('Public API access', 'Build custom integrations once the public Vox Pop API ships'),
    advancedCrm: f('Advanced CRM & segmentation', 'Audience segments, engagement scoring, and export tools'),
    dedicatedTenant: f('Dedicated infrastructure', 'Isolated database and storage for your organization'),
    domainVerification: f('Custom domain & DNS', 'Serve your Vox Pop pages from your own domain'),
    adIntegrations: f('Ad network integration', 'Upload listener data to Meta, Google, and other ad platforms'),
    ssoSaml: f('SSO / SAML', 'Single sign-on for your team via your identity provider'),
    dedicatedSupport: f('Dedicated account manager'),
} as const;

function included(feature: Omit<PlanFeature, 'included'>): PlanFeature {
    return { ...feature, included: true };
}

function comingSoon(feature: Omit<PlanFeature, 'included'>): PlanFeature {
    return { ...feature, included: false, comingSoon: true };
}

const PLANS: Plan[] = [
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
        // INBOX_BASE_URL, not BASE_URL: `/login` lives on apps/web. BASE_URL is
        // this app's own apex since the consolidation, where /login 404s.
        ctaHref: `${APP_CONFIG.INBOX_BASE_URL}/login`,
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
