import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

type PlanId = 'free' | 'creator_pro' | 'business' | 'enterprise';
type PlanTrack = 'individual' | 'organization';

interface PlanFeature {
    label: string;
    description?: string;
    included: boolean;
    comingSoon?: boolean;
}

interface Plan {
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
    smsVerification: f('Listener verification by Bluesky or text'),
    basicTranscriptions: f('Speech-to-text transcriptions', 'Automatic speech transcription on all incoming voice replies'),
    basicCrm: f('Basic listener CRM'),
    audioPlayback: f('Audio playback & raw download'),
    publicProfile: f('Public profile page'),
    // A number carries a real recurring cost, so on the free tier it is bought
    // separately, per number. Creator Pro includes one — the tier is built
    // around the hotline, and making people buy the headline feature on top of
    // the plan would be its own kind of dishonesty. Additional numbers are
    // separate on every tier.
    dedicatedPhone: f('Dedicated phone hotline', 'A dial-in number for listeners to call or text. One included with Creator Pro; additional numbers, and numbers on the free tier, are charged separately'),
    smsReplyBack: f('SMS reply-back from dashboard', 'Send up to 200 text replies per month straight from your inbox'),
    // Not "studio-quality": the adjective is banned by docs/voice.md § 6.
    // Two rows because the two denoisers cost different amounts: RNNoise is
    // free to run, ElevenLabs voice isolation is billed per minute
    // (docs/feature-gates.md § Two tracks: individual plans charge for cost).
    noiseRemoval: f('Noise removal', 'Background noise and hum removed from prompts and replies by Antiphony’s audio processing'),
    audioDenoising: f('Voice isolation', 'ElevenLabs voice isolation in place of standard noise removal, for prompts and their replies'),
    // Scores only: Clef cannot write text, so summaries and quotes were dropped
    // on 2026-10-07 (#1043). See docs/features/enrichment-ai-metadata.md.
    aiScoring: f('AI reply scoring', 'Sentiment, energy and engagement scores on every reply'),
    customWidgetThemes: f('Widget colors & logo', 'Match the widget to your brand colors and logo'),
    csvExport: f('CSV contact export', 'Export verified listener contacts, phone numbers, and notes'),
    atprotoIdentity: f('AT Protocol identity linking', 'Connect your Bluesky or AT Protocol handle to your Vox Pop account'),
    teamMembers: f('Team members', 'Add editors, moderators, and producers to your org'),
    sharedInbox: f('Shared inbox', 'Collaborative reply management across your team'),
    orgBranding: f('Organization branding', 'Custom logo, colors, and domain on your public pages, without Vox Pop branding'),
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
        // Named for the rung, not the price — the ladder reads Hobby → Creator
        // Pro, which is one buyer at two levels of seriousness rather than two
        // audiences (specs/positioning.md § 4). The `FREE` badge and the "$0"
        // in the price slot carry the cost; the name carries the posture.
        //
        // `id` stays `free`: it is a tier identifier read by the BFF's
        // require-tier middleware, apps/telephony and docs/features.yaml.
        // Renaming the display name is copy; renaming the tier is gating.
        name: 'Hobby',
        // No `period`. It read "forever", which is a promise about a retention
        // and pricing policy nobody has decided — see specs/positioning.md § 7.
        // "$0" on its own says everything true and nothing that is not.
        tagline: 'One person, one show, no budget',
        price: '$0',
        isCurrent: true,
        badge: 'FREE',
        cta: 'Ask your first question',
        ctaHref: `${APP_CONFIG.INBOX_BASE_URL}/login`,
        features: [
            included(FEATURES.unlimitedPrompts),
            included(FEATURES.widgetEmbed),
            included(FEATURES.smsVerification),
            included(FEATURES.basicTranscriptions),
            included(FEATURES.noiseRemoval),
            included(FEATURES.basicCrm),
            included(FEATURES.audioPlayback),
            included(FEATURES.publicProfile),
            // Free by policy when built: export is the way out (rule 4), and
            // widget colors cost nothing. specs/open-core-placement.md § 8.
            comingSoon(FEATURES.csvExport),
            comingSoon(FEATURES.customWidgetThemes),
        ],
    },
    {
        id: 'creator_pro',
        track: 'individual',
        name: 'Creator Pro',
        tagline: 'For when a show stops being a hobby',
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
            included(FEATURES.noiseRemoval),
            included(FEATURES.basicCrm),
            included(FEATURES.audioPlayback),
            included(FEATURES.publicProfile),
            included(FEATURES.smsReplyBack),
            included(FEATURES.audioDenoising),
            included(FEATURES.aiScoring),
            comingSoon(FEATURES.csvExport),
            comingSoon(FEATURES.customWidgetThemes),
            // Provisioning is off server-side (`TELEPHONY_DEDICATED_NUMBERS_ENABLED`)
            // until the flow is tested end-to-end.
            comingSoon(FEATURES.dedicatedPhone),
            comingSoon(FEATURES.atprotoIdentity),
        ],
    },
    {
        id: 'business',
        track: 'organization',
        name: 'Business & Networks',
        tagline: 'For teams, multi-show networks, and media brands',
        // Was $49/mo with a live-looking price. Nothing is purchasable yet, so
        // showing a price advertised a transaction that cannot happen. The
        // mailto CTA stays live because booking a call IS available — only the
        // price slot changes (see the `comingSoon` docblock above).
        price: null,
        comingSoon: true,
        badge: 'FOR TEAMS',
        cta: 'Book a call',
        ctaHref: `mailto:${APP_CONFIG.SALES_EMAIL}`,
        features: [
            included(FEATURES.unlimitedPrompts),
            included(FEATURES.widgetEmbed),
            included(FEATURES.smsVerification),
            included(FEATURES.basicTranscriptions),
            included(FEATURES.noiseRemoval),
            included(FEATURES.basicCrm),
            included(FEATURES.audioPlayback),
            included(FEATURES.publicProfile),
            // Everything below is unbuilt. These read `included` while the tier
            // showed a price, which is the same overstatement twice: a plan you
            // could not buy, listing features that do not exist. `orgs` ships
            // as a container with nothing scoped by it, so the team features
            // are design-stage too.
            comingSoon(FEATURES.dedicatedPhone),
            comingSoon(FEATURES.smsReplyBack),
            comingSoon(FEATURES.audioDenoising),
            comingSoon(FEATURES.aiScoring),
            comingSoon(FEATURES.customWidgetThemes),
            comingSoon(FEATURES.csvExport),
            comingSoon(FEATURES.adIntegrations),
            comingSoon(FEATURES.teamMembers),
            comingSoon(FEATURES.sharedInbox),
            comingSoon(FEATURES.orgBranding),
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
            included(FEATURES.noiseRemoval),
            included(FEATURES.basicCrm),
            included(FEATURES.audioPlayback),
            included(FEATURES.publicProfile),
            included(FEATURES.smsReplyBack),
            included(FEATURES.audioDenoising),
            included(FEATURES.aiScoring),
            comingSoon(FEATURES.csvExport),
            comingSoon(FEATURES.customWidgetThemes),
            // Provisioning is off server-side (`TELEPHONY_DEDICATED_NUMBERS_ENABLED`)
            // until the flow is tested end-to-end.
            comingSoon(FEATURES.dedicatedPhone),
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
