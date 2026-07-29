/**
 * Canonical marketing copy for the Vox Pop marketing site.
 *
 * All marketing pages pull from this file instead of hardcoding content.
 * This makes it easy to update messaging in one place and keep pages consistent.
 *
 * \u2500\u2500 Claim discipline \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
 * Copy here describes what SHIPS TODAY. Two traps this file has fallen
 * into before, both fixed in the 2026-07-28 audit:
 *
 * 1. **Vox Pop is not open source.** The open-source project is
 *    *Antiphony* (the audio call-and-response layer, docs.antiphony.dev).
 *    Never describe Vox Pop itself as open core / self-hostable \u2014 the
 *    apps are closed for now. Say "built on" Antiphony, not "is" open.
 * 2. **Roadmap features must read as roadmap.** Anything marked
 *    `comingSoon` in `plans.ts` (AI, analytics, teams, ad integrations,
 *    the public API) cannot appear here in the present tense. When you
 *    add a claim, grep `plans.ts` for it first.
 *
 * There is also no published RSS feed and no bulk data export \u2014 both
 * are tracked in `docs/tech-debt.md` \u00a7 Data export. Don't re-add either.
 */

import { APP_CONFIG } from '@/config/app';

/**
 * App-origin CTA target. The marketing site is a separate static export on
 * the apex, so a bare `/login` here 404s on voxpop.audio \u2014 it must point at
 * the inbox origin. Mirrors what SiteHeader/SiteFooter already do.
 */
const APP_URL = APP_CONFIG.BASE_URL;

export const marketingCopy = {
    hero: {
        headline: 'Your listeners have a lot to say. Let them.',
        subheadline:
            'Turn passive downloads into an active conversation. Collect studio-quality voice messages from your fans \u2014no apps, no logins, no stress.',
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
                    'Copy a tiny snippet of code and drop it on your site. WordPress, Squarespace, whatever \u2014it just works.',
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
                title: 'Social Videos',
                description:
                    'Turn any prompt or reply into a branded waveform video, sized for YouTube, Instagram, or TikTok. Generate it, download it, post it.',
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
            question: 'How does SMS verification work?',
            answer: 'When a listener submits a reply, they verify their phone number via a one-time SMS code. This prevents spam and gives you a verified contact for each person who responds.',
        },
        {
            question: 'What audio formats are supported?',
            answer: 'Replies are captured as WebM in most browsers and MP4 in Safari \u2014 both standard formats. You can download any reply from your inbox and convert it if your editor needs something else.',
        },
        {
            question: 'Can I customize the widget?',
            answer: 'The widget automatically adapts to your site\'s color scheme. Full theme customization is on the Creator Pro roadmap.',
        },
        {
            question: 'Is there a free plan?',
            answer: 'Yes. The free tier includes unlimited prompts and replies, the embeddable widget, SMS verification, and a basic listener CRM. Creator Pro and Business tiers will add AI features, advanced analytics, and team collaboration.',
        },
        {
            question: 'What happens to my data if I leave?',
            answer: 'You can download any reply\'s audio straight from your inbox, and you can delete your account and its data at any time from Settings. Bulk export of your full listener database is in the works.',
        },
        {
            question: 'Do I need to install an app?',
            answer: 'No. Your listeners record directly on your website through the embedded widget. No app download, no account creation \u2014just tap and talk.',
        },
    ],

    finalCta: {
        headline: 'Ready to hear from your audience?',
        subheadline: 'Set up your inbox in under five minutes. Free forever, no credit card required.',
        cta: 'Get Started',
        ctaHref: `${APP_URL}/login`,
    },

    // ── Growth / Teams page ─────────────────────────────────────────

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
                    'People who care enough to leave a voice message aren\'t just listeners \u2014they\'re your whales. By capturing their verified phone ID, you get a permanent, direct connection to your most engaged audience.',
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
};
