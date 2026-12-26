/**
 * Marketing copy for the apex, /growth and /mvno.
 *
 * Voice is governed by `docs/voice.md`; read it before editing anything in
 * this file. The short version: write it the way you'd explain Vox Pop to a
 * friend who runs a podcast. Plain words, normal sentences, and no slogans.
 * Anything not built yet carries a status mark or reads as plainly future.
 *
 * That last rule is why several blocks below are future-tense: Creator Pro
 * is not purchasable, and the /mvno ladder past voicemail is design-stage.
 * Do not promote either to present tense without checking the spec first.
 */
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
    /**
     * The apex hero, plus the document title/description pair. The live
     * widget (DemoEmbed.astro) sits beside it.
     */
    hero: {
        title: 'Vox Pop: voice messages from your listeners',
        description:
            'Post a question, share the link, and your listeners record an answer from their phone or browser. You get the audio, a transcript, and a way to reach them again. Free for one show.',
        headline: 'Get voice messages from your listeners.',
        subheadline:
            'Listeners record an answer from their phone or browser, with no app to install and no new account. You get the audio and a transcript.',
        cta: 'Ask your first question',
        ctaHref: `${APP_URL}/login`,
        ctaNote: 'Free for one show. No credit card.',
        // Creators can only sign in with an AT Protocol account, so say it next
        // to the button that asks for one.
        signInNote: "You'll sign in with a Bluesky account, or any other AT Protocol account.",
        signInHelp: 'How sign-in works',
        signInHelpHref: '/help/where-your-account-lives',
    },

    howItWorks: {
        title: 'How it works',
        subtitle: 'Setup takes about five minutes.',
        steps: [
            {
                number: '01',
                title: 'Ask a question',
                description: 'Sign in with your Bluesky account and write it in the dashboard. It gets its own page and a link.',
            },
            {
                number: '02',
                title: 'Share it',
                description:
                    'Drop the link in your show notes, newsletter or socials, or paste the widget into your site.',
            },
            {
                number: '03',
                title: 'Listen or read',
                description:
                    'Replies show up in your inbox with transcripts, so you can skim fifty and only play the good ones. Download any of them as an MP3.',
            },
        ],
        screenshot: {
            src: '/screens/inbox.png',
            /** The same reply on a phone, where the full inbox would be too small to read. */
            mobileSrc: '/screens/reply-mobile.png',
            alt: 'A listener reply open in the Vox Pop inbox, with the listener, a play button, a download button, the transcript and a private notes field.',
            caption: 'The inbox with one reply open. Sample replies.',
        },
    },

    faq: [
        {
            question: 'Is it free?',
            answer:
                "Yes, for one person running one show, and it isn't a trial. You get unlimited questions and replies, the website widget, transcripts and audio downloads. No credit card. Paid plans for bigger teams will come later.",
        },
        {
            question: 'Do listeners need an app or an account?',
            answer:
                "They don't need an app, and there's nothing new to sign up for. They open the link and press record, then confirm who they are with a Bluesky account or a code we text to their phone. Texted codes only work for +1 numbers, like the US and Canada, right now.",
        },
        {
            question: 'Do I need a Bluesky account?',
            answer:
                "Yes, or an account on any other AT Protocol server. It's how you sign in, so there's no separate Vox Pop password. If you don't have one, you can make one for free at bsky.app.",
        },
        {
            question: 'Can I take my recordings with me?',
            answer:
                "Yes. Every reply downloads as a normal audio file, and your sign-in is your own Bluesky account, so it stays yours if you leave. The audio platform underneath, Antiphony, is open source.",
        },
    ],

    finalCta: {
        headline: 'Ask your listeners something this week.',
        subheadline: 'Free for one show. Setup takes about five minutes.',
        cta: 'Ask your first question',
        ctaHref: `${APP_URL}/login`,
    },

    /**
     * /pricing. Only the free plan is real, so the page lists only the free
     * plan and mentions paid plans once. The plan data lives in `copy/plans.ts`.
     */
    pricing: {
        title: 'Pricing | Vox Pop',
        description:
            "Vox Pop is free for one person running one show. It isn't a trial, and you don't need a credit card.",
        headline: 'Free for one show',
        subheadline:
            "Asking questions and collecting voice replies is free for one person running one show. It isn't a trial, and you don't need a credit card.",
        includedTitle: "What's included",
        paidNote:
            "Paid plans for bigger shows and teams are on the way, with extras like AI reply scoring and call forwarding. They aren't for sale yet.",
        networksNote: 'Running a network?',
        networksLink: 'See Vox Pop for networks →',
    },

    /**
     * /growth, the networks page. One thing works today (the verified
     * listener count); the network-level tools are design-stage and get one
     * marked cell instead of a feature list.
     */
    growth: {
        hero: {
            badge: 'For podcast networks',
            headline: "Find out who's actually listening to your shows.",
            subheadline:
                'Each show on your network can collect voice replies from listeners, who confirm a phone number or a Bluesky account to send one. That gives you a count of people who spoke up, which you can show advertisers.',
            cta: 'Book a call',
        },
        points: [
            {
                status: 'IN PRODUCTION',
                title: 'A listener count advertisers can trust',
                description:
                    'Download numbers get questioned in every ad deal. A count of listeners who recorded a message and confirmed who they are is much harder to argue with.',
            },
            {
                status: 'IN DESIGN',
                title: 'Tools for the whole network',
                description:
                    "One listener list across all your shows, and a way to send it to Meta or Google as a custom audience. Neither is built yet, and we'd like to hear what your network needs.",
            },
        ],
    },

    /**
     * MVNO / carrier segment page (`/mvno`).
     *
     * Deliberately **not** linked from `SiteHeader`: the carrier deployment
     * model is design-stage (`specs/future/telecom-identity.md`), so this is a
     * direct-link page for sales outreach.
     *
     * The three integration steps work today. Everything past voicemail is
     * `specs/future/telecom-identity.md` and lives in the one IN DESIGN
     * `later` cell. Do not promote it without checking that spec first.
     */
    mvno: {
        hero: {
            badge: 'For MVNOs and carriers',
            headline: "Give your subscribers voicemail they'll actually use.",
            subheadline:
                'Vox Pop runs voicemail as a service: custom greetings, transcripts, and an inbox instead of a dial-in menu. It plugs in without changing how calls reach your network.',
            cta: 'Book a call',
        },
        integration: {
            title: 'How it works',
            steps: [
                {
                    number: '01',
                    title: 'Forward voicemail to us',
                    description:
                        'Your switch forwards calls on busy, no answer or unconditional, as it does today. Origination, E911 and attestation stay where they are.',
                },
                {
                    number: '02',
                    title: 'We greet, record and transcribe',
                    description: 'Callers hear a short line saying Vox Pop manages the voicemail, then the greeting your subscriber recorded. Every message is transcribed.',
                },
                {
                    number: '03',
                    title: 'Messages arrive in an inbox',
                    description:
                        'Subscribers read, search and play their messages on the web, and can download any of them as an MP3.',
                },
            ],
        },
        later: {
            status: 'IN DESIGN',
            title: 'What comes next',
            description:
                'A dedicated instance in your own environment, and using the identity your billing already verifies to vouch for subscribers elsewhere. Both are still being designed.',
        },
    },

    /**
     * /atproto — why Vox Pop is built on AT Protocol and Antiphony.
     *
     * Turns Bluesky / AT Protocol sign-in from a surprise at /login into an
     * explicit bet: Vox Pop is meant to be one of many audio inboxes on the
     * open social web. Keeps what works today (`IN PRODUCTION`) cleanly
     * separated from what is still being designed (`IN DESIGN`).
     */
    atproto: {
        title: 'Why AT Protocol | Vox Pop',
        description:
            'Vox Pop runs on AT Protocol and open-source Antiphony so your show can keep its identity and audio across apps, with Vox Pop as one of many audio inboxes.',
        hero: {
            badge: 'AT Protocol',
            headline: 'Why Vox Pop is built on AT Protocol.',
            subheadline:
                "We're betting that AT Protocol is how the open social web will work, and that Vox Pop should be one of many audio inboxes built on top of it. Your show should keep its identity and its recordings even if you switch tools later.",
            cta: 'Ask your first question',
            ctaHref: `${APP_URL}/login`,
            secondaryCta: 'How sign-in works →',
            secondaryHref: '/help/where-your-account-lives',
        },
        reasonsTitle: 'What that means for your show',
        reasons: [
            {
                number: '01',
                title: 'You bring your own account',
                description:
                    "You sign in with your Bluesky handle or any other AT Protocol server. Vox Pop doesn't issue your account and never sees your password, so your identity stays yours.",
            },
            {
                number: '02',
                title: 'One of many audio inboxes',
                description:
                    'Email works because you can switch from Gmail to Fastmail and keep your address and mail. Voice messages should work the same way. Vox Pop is our inbox, built on open formats so other apps can show up beside it.',
            },
            {
                number: '03',
                title: 'Open underneath',
                description:
                    'The audio layer under Vox Pop is Antiphony, which stores recordings, runs transcription, and publishes its lexicons under the MIT license. Anyone can inspect it, build another inbox on it, or host it themselves.',
            },
        ],
        statusTitle: "What works today, and what's next",
        statusPoints: [
            {
                status: 'IN PRODUCTION',
                title: 'AT Protocol sign-in and open-source Antiphony',
                description:
                    'Hosts sign in with any Bluesky or AT Protocol handle, and listeners can verify a reply with theirs or a phone number. Prompts and replies run on open-source Antiphony, and every recording downloads as a normal audio file or through the API.',
            },
            {
                status: 'IN DESIGN',
                title: 'Records in your own server and multiple inboxes',
                description:
                    "Writing reply records directly to your personal data server (PDS) and letting other AT Protocol apps read and write the same audio threads. Neither is finished yet, and both are where we're headed.",
            },
        ],
        cta: {
            headline: 'Try it with your Bluesky handle.',
            subheadline:
                "Free for one show. If you don't have an AT Protocol account yet, you can create one at bsky.app in a minute.",
            cta: 'Ask your first question',
            ctaHref: `${APP_URL}/login`,
            docsLabel: 'Read the Antiphony docs →',
        },
    },
};
