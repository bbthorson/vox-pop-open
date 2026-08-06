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
    monthlyPrice?: string;
    annualPrice?: string;
    period?: string;
    isCurrent?: boolean;
    /**
     * The tier isn't purchasable yet: the card renders "Coming Soon" in the
     * price slot and a disabled CTA, and its feature list reads as what the
     * plan *will* include. Distinct from `price: null`, which means
     * "priced by conversation" (custom/enterprise quoting).
     */
    comingSoon?: boolean;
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
    unlimitedPrompts: f('Unlimited web prompts & replies'),
    widgetEmbed: f('Website widget embed'),
    smsVerification: f('SMS verification on capture'),
    basicTranscriptions: f('Speech-to-text transcriptions', 'Automatic speech transcription on all incoming voice replies'),
    basicCrm: f('Basic listener CRM'),
    audioPlayback: f('Audio playback & raw download'),
    publicProfile: f('Public profile page'),
    socialVideoShare: f('Share video clips to social'),
    dedicatedPhone: f('Dedicated phone hotline', 'Twilio dial-in number (includes 500 call mins/mo) for listeners to call or text'),
    smsReplyBack: f('SMS reply-back from dashboard', 'Send up to 200 text replies per month straight from your inbox'),
    audioDenoising: f('Studio-quality audio denoising', 'Clean up background noise and room echo via Antiphony pipeline'),
    aiSummaries: f('AI response summaries & quotes', 'Automatic AI summarization, key quote extraction, and sentiment insights'),
    advancedAnalytics: f('Advanced analytics', 'Detailed engagement metrics and listener insights'),
    customWidgetThemes: f('Custom widget branding', 'Match the widget to your brand colors and hide Vox Pop branding'),
    csvExport: f('CSV contact export', 'Export verified listener contacts, phone numbers, and notes'),
    atprotoIdentity: f('AT Protocol identity linking', 'Connect your Bluesky or AT Protocol handle to your Vox Pop account'),
    teamMembers: f('Team members', 'Add editors, moderators, and producers to your org'),
    sharedInbox: f('Shared inbox', 'Collaborative reply management across your team'),
    orgBranding: f('Organization branding', 'Custom logo, colors, and domain on your public pages'),
    rolePermissions: f('Role-based permissions', 'Control who can publish, moderate, and manage'),
    apiAccess: f('Public API access', 'Build custom integrations once the public Vox Pop API ships'),
    adIntegrations: f('Ad network integration', 'Sync verified listener data to Meta, Google, and other ad platforms'),
    dedicatedTenant: f('Dedicated infrastructure', 'Isolated database and storage for your organization'),
    domainVerification: f('Custom domain & DNS', 'Serve your Vox Pop pages from your own domain'),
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
        cta: 'Get Started Free',
        ctaHref: `${APP_CONFIG.INBOX_BASE_URL}/login`,
        features: [
            included(FEATURES.unlimitedPrompts),
            included(FEATURES.widgetEmbed),
            included(FEATURES.smsVerification),
            included(FEATURES.basicTranscriptions),
            included(FEATURES.basicCrm),
            included(FEATURES.audioPlayback),
            included(FEATURES.publicProfile),
            included(FEATURES.socialVideoShare),
        ],
    },
    {
        id: 'creator_pro',
        track: 'individual',
        name: 'Creator Pro',
        tagline: 'Hotline, AI curation & studio audio for serious creators',
        // Not yet purchasable — no price, no signup link. The hotline this tier
        // is built around still has provisioning disabled server-side
        // (`TELEPHONY_DEDICATED_NUMBERS_ENABLED`), and there is no billing, so
        // the features below describe the planned plan rather than one you can
        // buy today. Restore price/monthlyPrice/annualPrice/period + the CTA
        // when it actually ships.
        price: null,
        comingSoon: true,
        badge: 'COMING SOON',
        cta: 'Coming Soon',
        ctaHref: null,
        features: [
            included(FEATURES.unlimitedPrompts),
            included(FEATURES.widgetEmbed),
            included(FEATURES.smsVerification),
            included(FEATURES.basicTranscriptions),
            included(FEATURES.basicCrm),
            included(FEATURES.audioPlayback),
            included(FEATURES.publicProfile),
            included(FEATURES.socialVideoShare),
            included(FEATURES.dedicatedPhone),
            included(FEATURES.smsReplyBack),
            included(FEATURES.audioDenoising),
            included(FEATURES.aiSummaries),
            included(FEATURES.customWidgetThemes),
            included(FEATURES.csvExport),
            comingSoon(FEATURES.atprotoIdentity),
            comingSoon(FEATURES.advancedAnalytics),
        ],
    },
    {
        id: 'business',
        track: 'organization',
        name: 'Business & Networks',
        tagline: 'For teams, multi-show networks, and media brands',
        price: '$49',
        monthlyPrice: '$49',
        annualPrice: '$39',
        period: 'month',
        badge: 'FOR TEAMS',
        cta: 'Contact Sales',
        ctaHref: `mailto:${APP_CONFIG.SALES_EMAIL}`,
        features: [
            included(FEATURES.unlimitedPrompts),
            included(FEATURES.widgetEmbed),
            included(FEATURES.smsVerification),
            included(FEATURES.basicTranscriptions),
            included(FEATURES.basicCrm),
            included(FEATURES.audioPlayback),
            included(FEATURES.publicProfile),
            included(FEATURES.socialVideoShare),
            included(FEATURES.dedicatedPhone),
            included(FEATURES.smsReplyBack),
            included(FEATURES.audioDenoising),
            included(FEATURES.aiSummaries),
            included(FEATURES.customWidgetThemes),
            included(FEATURES.csvExport),
            included(FEATURES.adIntegrations),
            included(FEATURES.teamMembers),
            included(FEATURES.sharedInbox),
            included(FEATURES.orgBranding),
            comingSoon(FEATURES.rolePermissions),
            comingSoon(FEATURES.apiAccess),
        ],
    },
    {
        id: 'enterprise',
        track: 'organization',
        name: 'Enterprise & Telecoms',
        tagline: 'Dedicated tenant infrastructure for carriers & enterprise self-hosters',
        // Not yet available — dedicated-tenant infrastructure and custom-domain
        // serving aren't built. Restore the "Talk to Engineering" mailto when
        // there's something to talk about.
        price: null,
        comingSoon: true,
        badge: 'COMING SOON',
        cta: 'Coming Soon',
        ctaHref: null,
        features: [
            included(FEATURES.unlimitedPrompts),
            included(FEATURES.widgetEmbed),
            included(FEATURES.smsVerification),
            included(FEATURES.basicTranscriptions),
            included(FEATURES.basicCrm),
            included(FEATURES.audioPlayback),
            included(FEATURES.publicProfile),
            included(FEATURES.socialVideoShare),
            included(FEATURES.dedicatedPhone),
            included(FEATURES.smsReplyBack),
            included(FEATURES.audioDenoising),
            included(FEATURES.aiSummaries),
            included(FEATURES.customWidgetThemes),
            included(FEATURES.csvExport),
            included(FEATURES.adIntegrations),
            included(FEATURES.teamMembers),
            included(FEATURES.sharedInbox),
            included(FEATURES.orgBranding),
            included(FEATURES.dedicatedTenant),
            included(FEATURES.domainVerification),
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
