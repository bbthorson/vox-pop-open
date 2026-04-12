/**
 * Canonical marketing copy for the Vox Pop marketing site.
 *
 * All marketing pages pull from this file instead of hardcoding content.
 * This makes it easy to update messaging in one place and keep pages consistent.
 */

export const marketingCopy = {
    hero: {
        headline: 'Your listeners have a lot to say. Let them.',
        subheadline:
            'Turn passive downloads into an active conversation. Collect studio-quality voice messages from your fans \u2014no apps, no logins, no stress.',
        cta: 'Start Collecting Voices',
        ctaHref: '/login',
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
                title: 'Social Sharing',
                description:
                    'Generate branded waveform videos from any prompt or reply. Share to Instagram, TikTok, or X with one click.',
            },
        ],
    },

    ethos: {
        title: 'Built Open. No Walled Gardens.',
        description:
            'Open API. RSS feeds. oEmbed. Self-host the whole thing. Vox Pop is built on open standards and designed with open social principles. We\'re working on deeper AT Protocol integration so your identity and content aren\'t locked to any one platform.',
    },

    faq: [
        {
            question: 'How does SMS verification work?',
            answer: 'When a listener submits a reply, they verify their phone number via a one-time SMS code. This prevents spam and gives you a verified contact for each person who responds.',
        },
        {
            question: 'What audio formats are supported?',
            answer: 'Recordings are captured as WebM audio, which works in all modern browsers. You can download them and convert to any format for your podcast workflow.',
        },
        {
            question: 'Can I customize the widget?',
            answer: 'The widget automatically adapts to your site\'s color scheme. Full theme customization is on the Creator Pro roadmap.',
        },
        {
            question: 'Is there a free plan?',
            answer: 'Yes. The free tier includes unlimited prompts and replies, the embeddable widget, SMS verification, and a basic listener CRM. Creator Pro and Business tiers add AI features, advanced analytics, and team collaboration.',
        },
        {
            question: 'What happens to my data if I leave?',
            answer: 'You can download all your audio files and listener data anytime. You own your audience data \u2014we just help you collect and manage it.',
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
        ctaHref: '/login',
    },

    // ── Open Standards page ──────────────────────────────────────────

    open: {
        hero: {
            badge: 'Open by Design',
            headline: 'Your audience. Your data.',
            headlineFaded: 'Your rules.',
            subheadline:
                'Vox Pop is built on open standards so your content, your audience data, and your identity are never locked to our platform.',
            cta: 'Read the API Docs',
            ctaHref: '/docs',
            secondaryCta: 'Get Started Free',
            secondaryCtaHref: '/login',
        },
        pillars: [
            {
                icon: 'Rss' as const,
                iconBg: 'bg-warning/10 text-warning',
                title: 'RSS Feeds',
                description:
                    'Every creator gets a standards-compliant RSS feed. Your content shows up in every podcast app and feed reader — not trapped behind a proprietary API.',
            },
            {
                icon: 'Code' as const,
                iconBg: 'bg-info/10 text-info',
                title: 'Public API',
                description:
                    'A real REST API with real documentation. Build custom integrations, export your data, automate your workflow. If you can see it in the dashboard, you can access it via the API.',
            },
            {
                icon: 'Globe' as const,
                iconBg: 'bg-success/10 text-success',
                title: 'Embeddable Everywhere',
                description:
                    'oEmbed support and web components let your content live wherever your audience is. Embed prompts on any website with two lines of code.',
            },
            {
                icon: 'Fingerprint' as const,
                iconBg: 'bg-primary/10 text-primary',
                title: 'Portable Identity',
                description:
                    'AT Protocol-style handles mean your identity isn\'t tied to us. Your handle, your profile, your content — portable by design.',
            },
        ],
        openCore: {
            title: 'Open Core, Fair Business',
            description:
                'The core of Vox Pop — recording, messaging, embeds, and the API — is open source. Premium features like AI transcription, analytics, and team tools are how we keep the lights on. You get transparency and portability; we get to build a sustainable business.',
        },
        cta: {
            headline: 'No lock-in. No surprises.',
            subheadline:
                'Read the docs, explore the API, or just sign up and start collecting voices. Your data is always yours.',
        },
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
                title: 'Retargeting that Works',
                description:
                    'Upload your listener list to Meta or Google and serve ads directly to people who already love the show. No guessing, no wasted spend.',
            },
            {
                icon: 'Database' as const,
                iconBg: 'bg-success/10 text-success',
                title: 'Lookalike Growth',
                description:
                    'Take your verified super-fans and tell the ad algorithms: "Find me more people like this." The most efficient way to grow with high-quality listeners.',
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
