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
                'Each show on your network can collect voice replies from listeners who verify a phone number to send one. That gives you a count of real people you can show advertisers.',
            cta: 'Book a call',
        },
        points: [
            {
                status: 'IN PRODUCTION',
                title: 'A listener count advertisers can trust',
                description:
                    'Download numbers get questioned in every ad deal. A count of listeners who recorded a message and confirmed their phone number is much harder to argue with.',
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
                    description: 'Subscribers record their own greeting or use a branded one. Every message is transcribed.',
                },
                {
                    number: '03',
                    title: 'Messages arrive in an inbox',
                    description:
                        'Subscribers read, search and share messages on the web, and can answer with a voice reply instead of calling back.',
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
