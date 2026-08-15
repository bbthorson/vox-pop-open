import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

/**
 * The dashboard origin (apps/web), NOT this app.
 *
 * Was `APP_CONFIG.BASE_URL`, which apps/marketing pinned at the inbox host so
 * these CTAs left the apex. Since the consolidation BASE_URL *is* the apex —
 * correct for this app's own canonical URLs, fatal for a `/login` link, which
 * apps/public does not serve (it falls through to the `[handle]` catch-all and
 * 404s). See the same note in SiteHeader.tsx.
 */
const APP_URL = APP_CONFIG.INBOX_BASE_URL;

export const marketingCopy = {
    hero: {
        headline: 'Your listeners have a lot to say. Let them.',
        subheadline:
            'Turn passive downloads into an active conversation. Collect studio-quality voice messages from your fans —no apps, no logins, no stress.',
        cta: 'Start Collecting Voices',
        ctaHref: `${APP_URL}/login`,
    },

    howItWorks: {
        title: 'How It Works',
        subtitle: 'Three steps to your first voice reply.',
        steps: [
            {
                number: '01',
                icon: 'Mic' as const,
                title: 'Ask a Question',
                description:
                    'Drop a prompt in your dashboard. "What\'s your worst first date?" "Who won the debate?" You ask, they answer.',
            },
            {
                number: '02',
                icon: 'Code' as const,
                title: 'Paste the Code',
                description:
                    'Copy a tiny snippet of code and drop it on your site. WordPress, Squarespace, whatever —it just works.',
            },
            {
                number: '03',
                icon: 'FileAudio' as const,
                title: 'Drag, Drop, Publish',
                description:
                    'Listen to the replies, pick the winners, and drag the audio file right into your edit. You get content; they get fame.',
            },
        ],
    },

    features: {
        title: 'Everything you need to own your audience',
        subtitle: 'Stop renting attention on other platforms. Build a direct line to the people who care.',
        items: [
            {
                icon: 'Inbox' as const,
                title: 'Voice Inbox',
                description:
                    'All your listener audio replies in one organized feed. Listen, rate, tag, and download recordings right from your dashboard.',
            },
            {
                icon: 'Users' as const,
                title: 'Listener CRM',
                description:
                    'Every replier becomes a verified contact. See their history, add notes, and build a real database of your most engaged fans.',
            },
            {
                icon: 'Code' as const,
                title: 'Embeddable Widget',
                description:
                    'Add a recording widget to any page with two lines of code. It works on every platform and adapts to your site\'s design.',
            },
            {
                icon: 'Share2' as const,
                title: 'Shareable Links',
                description:
                    'Every prompt and reply gets its own URL, ready for show notes, a newsletter, or a post — and it unfurls with a playable preview.',
            },
        ],
    },

    ethos: {
        title: 'Your audience. Your audio. No lock-in.',
        description:
            'You sign in with your Bluesky handle, so your identity is yours — not an account you rent from us. Every reply is a real audio file you can download and drop straight into your edit. And the audio layer underneath is Antiphony, our open-source call-and-response infrastructure, so your recordings never sit in a black box.',
    },

    faq: [
        {
            question: 'Is there a free plan?',
            answer: 'Yes! Free includes unlimited web prompts and replies, the embeddable website widget, SMS phone OTP verification, automatic speech-to-text transcriptions, and raw audio downloads. You can create as many prompts as you want without paying a cent.',
        },
        {
            question: 'What is planned for Creator Pro?',
            answer: 'Creator Pro is still in development — it is not available to buy yet, and pricing has not been announced. It is being built for serious podcasters and creators who need a dedicated phone hotline number, SMS reply-back straight from the dashboard, Antiphony studio audio denoising, AI summaries and key quote extraction, custom widget branding, and CSV contact exports. Everything on the Free plan stays free.',
        },
        {
            question: 'How does SMS verification work?',
            answer: 'When a listener submits a reply via the web widget, they verify their phone number via a one-time SMS code. This eliminates spam and builds a verified list of your most passionate listeners.',
        },
        {
            question: 'Are transcriptions included on the free tier?',
            answer: 'Yes! Every voice reply gets automatic speech-to-text transcription on the Free plan, so you can quickly skim replies. Higher-level AI summaries, sentiment insights, and key quote extraction across prompt feeds are planned for Creator Pro.',
        },
        {
            question: 'How will studio audio denoising work?',
            answer: 'Creator Pro will route listener audio through our Antiphony audio pipeline to clean up background noise, hum, and room echo, giving you broadcast-ready audio to drop straight into your edit. This ships with Creator Pro.',
        },
        {
            question: 'What happens to my data if I leave?',
            answer: 'You can download raw audio recordings directly from your inbox anytime, on any plan. CSV export of your full listener database is planned for Creator Pro.',
        },
    ],

    finalCta: {
        headline: 'Ready to hear from your audience?',
        subheadline: 'Set up your inbox in under five minutes. Free forever, no credit card required.',
        cta: 'Get Started',
        ctaHref: `${APP_URL}/login`,
    },

    growth: {
        hero: {
            badge: 'For Teams and Networks',
            headline: 'RSS feeds are great for distribution.',
            headlineFaded: 'They\'re terrible for business.',
            subheadline:
                'Stop guessing who your listeners are. Start owning the relationship. Build a verified, first-party database of your super-fans.',
            cta: 'Contact Sales',
            secondaryCta: 'View Creator Features',
        },
        valueProps: [
            {
                icon: 'Users' as const,
                iconBg: 'bg-info/10 text-info',
                title: 'The Super-Fan Theory',
                description:
                    'People who care enough to leave a voice message aren\'t just listeners —they\'re your whales. By capturing their verified phone ID, you get a permanent, direct connection to your most engaged audience.',
            },
            {
                icon: 'Target' as const,
                iconBg: 'bg-destructive/10 text-destructive',
                title: 'An Audience You Actually Own',
                description:
                    'A verified phone identity per replier, held as first-party data — not a rented follower count on a platform that can change the rules next quarter.',
            },
            {
                icon: 'Database' as const,
                iconBg: 'bg-success/10 text-success',
                title: 'Built for Activation',
                description:
                    'That verified list is the input ad platforms want for retargeting and lookalike audiences. Direct Meta and Google integrations are on the roadmap — talk to us about where your network needs them.',
            },
        ],
        cta: {
            headline: 'Built for podcast networks and media companies',
            subheadline:
                'Vox Pop gives your team a shared inbox, verified listener data, and the tools to turn engagement into revenue.',
            ctaText: 'Contact Sales',
        },
    },

    /**
     * MVNO / carrier segment page (`/mvno`).
     *
     * Deliberately **not** linked from `SiteHeader` — the carrier deployment
     * model is design-stage (`specs/future/telecom-identity.md`), so this is a
     * direct-link page for sales outreach rather than site-wide positioning.
     * Add a nav entry when the deployment story ships.
     *
     * Copy discipline: what ships today (the voicemail pipeline, transcription,
     * the inbox) is stated plainly; everything still being designed — carrier
     * deployment, bulk provisioning, verified identity — is marked
     * forward-looking in the copy itself, following the `growth.valueProps`
     * precedent ("on the roadmap — talk to us"). Do not promote a roadmap item
     * to present tense here without checking the spec first.
     */
    mvno: {
        hero: {
            badge: 'For MVNOs and Carriers',
            headline: 'Every MVNO resells the same network.',
            headlineFaded: 'Voicemail is yours to change.',
            subheadline:
                'Your subscribers ignore the voicemail you already pay to operate. Replace it with async voice they actually use — recorded against your greeting, transcribed, and answered from an inbox instead of a keypad.',
            cta: 'Talk to us',
            secondaryCta: 'See the product',
        },
        valueProps: [
            {
                icon: 'Signal' as const,
                iconBg: 'bg-info/10 text-info',
                title: 'Differentiation you actually control',
                description:
                    'Wholesale rates, coverage and handsets are set by the network you resell. Voicemail is one of the few subscriber-facing surfaces that is genuinely yours — and it is the one nobody has meaningfully improved since the answering machine.',
            },
            {
                icon: 'Server' as const,
                iconBg: 'bg-success/10 text-success',
                title: 'You already run the hard part',
                description:
                    'Provisioning, porting and lifecycle events live in your BSS/OSS, not ours. Our telephony tier is provider-agnostic by design — it speaks an internal call-instruction format, not one vendor\'s dialect — so the integration is a routing change and a mailbox lookup.',
            },
            {
                icon: 'BadgeCheck' as const,
                iconBg: 'bg-destructive/10 text-destructive',
                title: 'A verified identity layer, as a byproduct',
                description:
                    'Replacing voicemail means resolving every subscriber to a durable identity — which is the groundwork for verification services you could offer well beyond the mailbox. This part is still in design; talk to us about where it would fit your roadmap.',
            },
        ],
        integration: {
            title: 'What the integration looks like',
            subtitle:
                'Four steps, none of which ask you to change how calls reach your network.',
            steps: [
                {
                    number: '01',
                    title: 'Point voicemail at us',
                    description:
                        'Your switch forwards on busy, no-answer or unconditional — whatever you route today. We answer as a terminating service; origination, E911 and attestation stay yours.',
                },
                {
                    number: '02',
                    title: 'We greet, record and transcribe',
                    description:
                        'Subscribers get their own greeting, or a stock one you brand. Every message is transcribed automatically, so voicemail becomes something you read at a glance instead of something you dial into.',
                },
                {
                    number: '03',
                    title: 'Messages land in an inbox',
                    description:
                        'Searchable, shareable, and answerable with a voice reply rather than a callback. Web today; a native subscriber app is on the roadmap.',
                },
                {
                    number: '04',
                    title: 'Deployed in your environment',
                    description:
                        'A dedicated instance rather than shared multi-tenant infrastructure, so residency and retention stay under your policy. Deployment model is in design — this is the conversation we want to have with you.',
                },
            ],
        },
        cta: {
            headline: 'Voicemail is the last thing on your roadmap. It should not be.',
            subheadline:
                'It is the one service every subscriber has, nobody enjoys, and you are already paying to run. We would like to hear how yours works today.',
            ctaText: 'Talk to us',
        },
    },
};
