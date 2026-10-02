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
            'Listeners record an answer from their phone or browser, with no app or account. You get the audio and a transcript.',
        cta: 'Ask your first question',
        ctaHref: `${APP_URL}/login`,
        ctaNote: 'Free for one show. No credit card.',
    },

    howItWorks: {
        title: 'How it works',
        subtitle: 'Setup takes about five minutes.',
        steps: [
            {
                number: '01',
                title: 'Ask a question',
                description: 'Write it in the dashboard. It gets its own page and a link.',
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
            alt: 'The Vox Pop inbox with one reply open: the reply list on the left, and on the right the replier, a play button, the transcript, sentiment and engagement tags, and a private notes field.',
            caption: 'The inbox, one reply open',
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
                'No. They open the link, press record and confirm their phone number with a one-time code. That keeps spam out and means every reply is from a real person.',
        },
        {
            question: 'Can I take my recordings with me?',
            answer:
                "Yes. Every reply downloads as a normal audio file, and you sign in with your own Bluesky account rather than one we issue. The audio platform underneath, Antiphony, is open source.",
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
            "Everything Vox Pop does today is free for one person running one show. It isn't a trial, and you don't need a credit card.",
        includedTitle: "What's included",
        paidNote:
            "Paid plans for bigger shows and teams are on the way. They aren't for sale yet, so there's nothing to compare here.",
        networksNote: 'Running a network?',
        networksLink: 'See Vox Pop for networks →',
    },

    growth: {
        hero: {
            badge: 'For networks and media companies',
            headline: "Find out who's actually listening to your shows.",
            subheadline:
                'Podcast ad rates are mostly priced on downloads, and buyers know how soft that number is. Vox Pop lets each of your shows collect voice replies from listeners who verify a phone number to send them. That gives you a count of real people you can put in front of an advertiser.',
            cta: 'Book a call',
            secondaryCta: 'See how it works for one show',
        },
        valueProps: [
            {
                status: 'IN PRODUCTION',
                title: 'A listener count advertisers can trust',
                description:
                    'Download numbers get questioned in every ad deal. A count of listeners who recorded a message and confirmed their phone number is much harder to argue with.',
            },
            {
                status: 'IN DESIGN',
                title: 'One listener list for the whole network',
                description:
                    "If the network holds the list instead of each show, you can see who listens to more than one of your shows. A single show can't see that from its own feed.",
            },
            {
                status: 'IN DESIGN',
                title: 'Ad platform export',
                description:
                    "A verified phone list is what custom and lookalike audiences are built from. Sending the list to Meta or Google isn't built yet. The list itself is the part that takes time to build, so it's worth starting now.",
            },
        ],
        cta: {
            headline: 'Talk to us about your network',
            subheadline:
                "We'll walk through how it would work across your shows, and be clear about what's built today and what's still planned.",
            ctaText: 'Book a call',
        },
    },

    /**
     * MVNO / carrier segment page (`/mvno`).
     *
     * Deliberately **not** linked from `SiteHeader`: the carrier deployment
     * model is design-stage (`specs/future/telecom-identity.md`), so this is a
     * direct-link page for sales outreach. Add a nav entry when the deployment
     * story ships.
     *
     * Status is carried by each `status` mark (docs/voice.md § 5). Everything
     * past voicemail is `specs/future/telecom-identity.md` and is marked IN
     * DESIGN. Do not promote a step to IN PRODUCTION without checking that
     * spec first.
     */
    mvno: {
        hero: {
            badge: 'For MVNOs and carriers',
            headline: "Give your subscribers voicemail they'll actually use.",
            subheadline:
                'Vox Pop runs voicemail as a service for MVNOs: custom greetings, transcripts, and an inbox instead of a dial-in menu. Longer term, the billing relationship you already have proves who each subscriber is, and that could become a verified-identity service.',
            cta: 'Book a call',
            secondaryCta: 'See what works today',
        },
        valueProps: [
            {
                status: 'IN PRODUCTION',
                title: 'Voicemail is yours to change',
                description:
                    "You resell someone else's network, coverage and handsets, but voicemail is a service you control. It also hasn't changed much in decades, so there's a lot of room to make it better.",
            },
            {
                status: 'IN DESIGN',
                title: 'Your subscribers are already verified',
                description:
                    'Subscribers prove who they are when they activate and again every time they pay. Right now that sits in your billing system. It could back a service that vouches for them elsewhere.',
            },
            {
                status: 'IN DESIGN',
                title: 'What comes after voicemail',
                description:
                    'Voicemail people like gives them a reason to open your app, which makes room for things like a rewards program. A verified identity could also support payments billed to the phone account. Each step builds on the one before it.',
            },
        ],
        integration: {
            title: 'How the integration works',
            subtitle: 'Four steps. None of them change how calls reach your network.',
            steps: [
                {
                    number: '01',
                    status: 'IN PRODUCTION',
                    title: 'Forward voicemail to us',
                    description:
                        'Your switch forwards calls on busy, no answer or unconditional, the same way it does today. We pick up as a terminating service. Origination, E911 and attestation stay where they are.',
                },
                {
                    number: '02',
                    status: 'IN PRODUCTION',
                    title: 'Greet, record, transcribe',
                    description:
                        'Subscribers record their own greeting or use a branded one. Every message is transcribed, so people can read their voicemail instead of dialing in to hear it.',
                },
                {
                    number: '03',
                    status: 'IN PRODUCTION',
                    title: 'Messages arrive in an inbox',
                    description:
                        "Subscribers can search and share messages, and answer with a voice reply instead of calling back. It's web-only for now. There's no native subscriber app yet.",
                },
                {
                    number: '04',
                    status: 'IN DESIGN',
                    title: 'Run it in your environment',
                    description:
                        "A dedicated instance instead of shared infrastructure, so data residency and retention follow your policies. This deployment model is still being designed, and we'd like your input on it.",
                },
            ],
        },
        cta: {
            headline: "Let's talk about your voicemail",
            subheadline:
                "Every subscriber already has voicemail and you're already paying to run it. We can show you what it looks like when it's good.",
            ctaText: 'Book a call',
        },
    },
};

/**
 * Reply-log heroes — the landing hero as the week's replies, with what became
 * of each one.
 *
 * Replaces the "headline + subhead + demo widget" hero that every SaaS apex
 * ships, with an artefact the product actually produces rather than a claim
 * about it.
 *
 * ## Why this is a log and not an episode rundown
 *
 * The first version of this was a broadcast run sheet — segments, in-points,
 * a running total, "your next episode is already half written." It was wrong,
 * and wrong in a way worth recording so it does not come back.
 *
 * A run sheet asserts that the replies are scheduled into the show. That
 * describes a call-in format, which is one use of this product and not the
 * main one. A producer is usually after something broader: an enhancement to a
 * show that already works, and a way to know who is out there. Plenty of
 * useful questions are asked with no intention of publishing any of the
 * answers.
 *
 * So the artefact is a log of what came in and what was decided about it. The
 * `disposition` column is the whole correction: `aired` is one value among
 * four, and `filed` — kept, never published — sits right next to it as an
 * equally legitimate outcome. In-points are gone with the run sheet; a
 * position in an episode is meaningless for a reply that never enters one.
 *
 * ## Why this is keyed by audience
 *
 * The log speaks to someone who already publishes something. `creator` is the
 * one that ships today on the apex; `network` (for /growth) and `mvno` (for
 * /mvno) are the intended next keys, and adding one is a data change —
 * `ReplyLogHero.astro` reads nothing but this shape.
 *
 * Durations are the only authored numbers; the total is derived, because a
 * column that does not add up is the first thing a producer notices. The data
 * is illustrative and the sheet labels itself a sample, so it cannot be read
 * as the visitor's own inbox.
 */
export type ReplyDisposition = 'aired' | 'filed' | 'replied' | 'screening';

export interface ReplyLogEntry {
    /** Who sent it. Directory inversion — "Hodgson, Mary". */
    who: string;
    /** Which capture channel it arrived through. */
    source: string;
    /** Runtime in seconds. The total is derived from these. */
    seconds: number;
    disposition: ReplyDisposition;
}

export interface ReplyLogHero {
    /** Who this variant is written for. Not rendered — it documents the key. */
    audience: string;
    headline: string;
    subheadline: string;
    cta: string;
    ctaHref: string;
    ctaNote: string;
    sheet: {
        title: string;
        meta: string;
        entries: ReplyLogEntry[];
    };
}

export const replyLogHeroes = {
    creator: {
        audience: 'Producers of a show that already works, monetized or not',
        headline: 'A show reaches thousands of people and comes back as a number.',
        subheadline:
            'It should come back in their voices. Some of what arrives goes into the next episode. Some of it never leaves the inbox and is still the most useful thing that week.',
        cta: 'Ask the first question',
        ctaHref: `${APP_URL}/login`,
        ctaNote: 'Free · unlimited replies · no card',
        sheet: {
            title: 'Replies — week of 18 Aug',
            meta: 'One question asked',
            entries: [
                { who: 'Hodgson, Mary', source: 'phone hotline', seconds: 72, disposition: 'aired' },
                { who: 'Patel, Dev', source: 'web widget', seconds: 48, disposition: 'filed' },
                { who: 'Anon.', source: 'embed', seconds: 123, disposition: 'screening' },
                { who: 'Okonkwo, Ada', source: 'share link', seconds: 65, disposition: 'aired' },
                { who: 'Whitfield, Sam', source: 'web widget', seconds: 39, disposition: 'replied' },
            ],
        },
    },
} as const satisfies Record<string, ReplyLogHero>;
