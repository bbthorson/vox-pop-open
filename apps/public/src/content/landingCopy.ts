/**
 * Marketing copy for the apex, /growth and /mvno.
 *
 * Voice is governed by `docs/voice.md` — read it before editing anything in
 * this file. The short version: state the situation, state how it should be,
 * stop. No narrator (`we` never appears; `you` only where ownership is the
 * literal claim). Concrete nouns over abstractions. Every normative claim
 * about something unbuilt carries a status mark in the mono meta layer, never
 * inline in the prose.
 *
 * That last rule is why several blocks below read as future-tense: Creator Pro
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
     * The apex's POSITIONING line — document title and meta description.
     *
     * No longer the on-page hero: since the reply-log treatment landed, the
     * visible hero is `replyLogHeroes.creator` and the H1 is its headline.
     * This copy kept its job as the title/description pair, where a plain
     * benefit statement still outperforms a run sheet — an unfurled link and
     * a search result have no room for a table.
     *
     * Kept single-sourced rather than inlined in index.astro so the two
     * cannot drift, and so this block does not read as dead code.
     *
     * Reworked 2026-09-01. The previous pair predated the voice standard and
     * was quoted in docs/voice.md § 8 as the worked "needs work" example
     * ("Turn passive downloads…", "studio-quality") while still shipping as
     * the live meta description. The title was the § 8 considered exception
     * ("Let them.") — revisited here as part of a full rework rather than
     * churned on its own, exactly as that note prescribed.
     */
    /**
     * The apex hero and the document title/description.
     *
     * Rewritten 2026-09-01 under the "Hear It" proposal: the page now opens
     * on sound (HeroPlayer.tsx) and the words around it say what the product
     * is in the first sentence. `thesis` is positioning.md § 1 verbatim — the
     * one line that doc says belongs in public copy as written.
     */
    hero: {
        title: 'Vox Pop — Voice replies from your listeners',
        description:
            'Vox Pop collects voice replies from your audience — from a link, a widget on your site, or a phone line. Every reply lands in your inbox transcribed, with the person who sent it attached. Free for one show.',
        thesis: 'Voice carries more than text and asks less than video. The tooling for it stopped at voicemail.',
        headline: 'Ask your listeners a question. Hear them answer.',
        subheadline:
            'Vox Pop collects voice replies from your audience — from a link, a widget on your site, or a phone line. Every reply lands in your inbox transcribed, with the person who sent it attached.',
        cta: 'Ask your first question',
        ctaHref: `${APP_URL}/login`,
        ctaNote: 'Free for one show · no card',
    },

    howItWorks: {
        title: 'How it works',
        subtitle: 'About five minutes, start to finish.',
        steps: [
            {
                number: '01',
                title: 'Ask a question',
                description:
                    'Write it in the dashboard. It gets its own page, a link, and two lines of embed code.',
            },
            {
                number: '02',
                title: 'Share it anywhere',
                description:
                    'Paste the widget on your site, drop the link in the show notes or a post — or give listeners a number to call.',
                // docs/voice.md § 5: the phone line is Creator Pro and not yet
                // purchasable, so the sentence states it and the mark qualifies it.
                mark: 'Phone line · Creator Pro · not yet available',
            },
            {
                number: '03',
                title: 'Listen, or just read',
                description:
                    'Replies arrive in your inbox already transcribed. Play the ones worth airing; skim the rest. Everyone who replied is a contact you can reach again.',
            },
        ],
    },

    /**
     * Beat 3 of the homepage — the payoff beyond the clip. Sits beside the
     * first product screenshots the site has ever had (design-system-public.md
     * § 7: screenshots are neither photography nor illustration).
     */
    whatComesBack: {
        title: 'Every reply is an audio file and a person.',
        body:
            'Replies are transcribed the moment they arrive, so a hundred of them can be skimmed instead of played. Tag them, rate them, download the MP3 and drop it into the edit. Everyone who replies verified a phone number to do it — so your regulars stop being download counts and start being people with a history.',
        points: [
            { title: 'Transcribed on arrival', description: 'Read before you listen. Search what was said, not just who said it.' },
            { title: 'Tag, rate, file', description: 'Mark the keepers, note the follow-ups, and find both again in a month.' },
            { title: 'Download the MP3', description: 'Ordinary audio files, yours to drop into any edit.' },
            { title: 'A record per person', description: 'Notes, history and a verified number for everyone who has ever replied.' },
        ],
        screenshots: [
            {
                src: '/screens/inbox.png',
                alt: 'The Vox Pop inbox with one reply open: the reply list on the left, and on the right the replier, a play button, the transcript, sentiment and engagement tags, and a private notes field.',
                caption: 'The inbox, one reply open',
            },
        ],
    },

    /**
     * Rendered as a spec plate rather than a centred paragraph — see the
     * Dial Tone study. Ownership claims read as checkable facts in a spec
     * layout and as reassurance in prose, and this section is making the
     * former argument.
     */
    ethos: {
        title: 'Your audience. Your audio. No lock-in.',
        description:
            'Every claim on this page about who owns what, stated as something that can be checked rather than something to be taken on trust.',
        specs: [
            { key: 'Sign-in', value: 'a Bluesky handle' },
            { key: 'Identity', value: 'held by the person, not rented' },
            { key: 'Recordings', value: 'ordinary audio files, downloadable' },
            { key: 'Transcripts', value: 'plain text, on every plan' },
            { key: 'Audio layer', value: 'Antiphony, open source' },
            { key: 'Lock-in', value: 'none' },
        ],
    },

    faq: [
        {
            question: 'Is there a free plan?',
            answer:
                'Free is the whole product as it stands: unlimited web prompts and replies, the embeddable widget, SMS verification, automatic transcription, and raw audio downloads. No card. It is built for one person running one show, and that is most people who use it.',
        },
        {
            question: 'What is planned for Creator Pro?',
            answer:
                'The step up from one person to a working operation: SMS reply-back from the dashboard, Antiphony studio denoising, AI summaries and quote extraction, custom widget branding, and CSV contact export. Nothing on any paid plan is purchasable yet and no prices have been set.',
        },
        {
            question: 'What does a phone number cost?',
            answer:
                'On the free tier a dial-in number is bought separately, per number, because a number carries a recurring cost of its own. Creator Pro includes one — the hotline is what that tier is built around. Additional numbers are separate on any tier. Nothing here is purchasable yet, so no rate has been set.',
        },
        {
            question: 'How does SMS verification work?',
            answer:
                'A listener submitting a reply confirms their phone number with a one-time code. It costs a spammer more than the reply is worth, and it turns every replier into a contact that can be reached again.',
        },
        {
            question: 'Are transcriptions included on the free tier?',
            answer:
                'Every reply is transcribed automatically, on every plan. Summaries, sentiment and quote extraction across a whole prompt feed are the Creator Pro version of this, and are not built yet.',
        },
        {
            question: 'How will studio denoising work?',
            answer:
                'Listener audio routes through the Antiphony pipeline to take out background noise, hum and room echo, so what lands is closer to broadcast-ready. This ships with Creator Pro rather than today.',
        },
        {
            question: 'What happens to the recordings on the way out?',
            answer:
                'Raw audio downloads from the inbox, on any plan, and the files are ordinary audio rather than something that only opens here. Bulk CSV export of the contact list is planned for Creator Pro.',
        },
    ],

    finalCta: {
        headline: 'Free for one show. Not a trial.',
        subheadline:
            'The free tier is the whole product for one person running one show. Setup takes about five minutes.',
        cta: 'Ask your first question',
        ctaHref: `${APP_URL}/login`,
    },

    /**
     * /pricing header + rate-card framing. The plans themselves live in
     * `content/plans.ts`; the per-feature matrix in `content/pricingMatrix.ts`.
     * Everything here is subject to the same rule as the FAQ: nothing above
     * the free tier is purchasable, so nothing here may read as a checkout.
     */
    pricing: {
        title: 'Pricing | Vox Pop',
        description:
            'The whole product is free for one person running one show. The rungs above it — Creator Pro, networks, carrier deployments — are listed, and none is purchasable yet.',
        headline: 'Free for one show. Priced later for teams.',
        subheadline:
            'Everything one person needs to run a show on Vox Pop costs nothing — and it isn’t a trial. Plans for a working show, for networks and for carriers are being designed and aren’t for sale yet. Here is what each will include.',
        ratesTitle: 'The ladder',
        ratesSubtitle:
            'A rung is listed when its shape is decided, and priced when it can be bought.',
        matrixTitle: 'Every plan, line by line',
        matrixSubtitle:
            'What each rung includes today, and what it is specced to include. A column without a rate is a plan that cannot be bought yet.',
    },

    growth: {
        hero: {
            badge: 'For networks and media companies',
            headline: 'Downloads say how many.',
            headlineFaded: 'Voices say who.',
            subheadline:
                'Every rate card in podcasting is priced off downloads — the weakest number in advertising. A network on Vox Pop holds one verified list of the people who actually called in, across every show on the slate. That is a number a media kit cannot fake, and a list you own rather than rent.',
            cta: 'Book a call',
            secondaryCta: 'See it for one show',
        },
        valueProps: [
            {
                status: 'IN PRODUCTION',
                title: 'A number a media kit cannot fake',
                description:
                    'Download counts are contested, and every network\'s are. The count of listeners who recorded a message is not: each one verified a phone number to do it. It is an audience figure a buyer has no reason to discount.',
            },
            {
                status: 'IN DESIGN',
                title: 'One list across the whole slate',
                description:
                    'A network holding one phone-keyed list across its slate knows who listens to more than one show. No individual show can know that — a show only sees its own feed. It is the thing a network has and its shows do not, and the reason to hold the list at the network rather than per show.',
            },
            {
                status: 'IN DESIGN',
                title: 'The list is the asset. The pipes are not built.',
                description:
                    'A verified phone list is what matched and lookalike audiences are built from. Exporting one and pushing it into an ad platform does not exist here yet. Worth stating plainly: the asset is the part that takes years to accumulate, and the export is the part that takes weeks to write.',
            },
        ],
        cta: {
            headline: 'Every network has the same downloads problem.',
            subheadline:
                'Almost none of them have a list of the people behind the number. That is a conversation worth having before the next rate card.',
            ctaText: 'Book a call',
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
     * Copy discipline, per `docs/voice.md` § 5: status is carried by an explicit
     * `status` mark rendered in the mono meta layer, NOT hedged inline in the
     * prose. That is why each value prop and integration step now has a
     * `status` field, and why the descriptions read as flat statements — the
     * mark does the qualifying, so the sentence does not have to. `growth`
     * above carries the same fields for the same reason.
     *
     * Scope widened 2026-08-23 from voicemail-only to the full ladder
     * (voicemail → identity → loyalty → the account). The wedge is what is
     * buildable; the ladder is why the meeting happens. Everything past rung 1
     * is `specs/future/telecom-identity.md` and is marked IN DESIGN. Do not
     * promote a rung to IN PRODUCTION without checking that spec first.
     */
    mvno: {
        hero: {
            badge: 'For MVNOs and carriers',
            headline: 'Everyone needs a phone plan. Everyone needs someone to vouch for who they are.',
            headlineFaded: 'Those have been the same company all along.',
            subheadline:
                'People cancel everything else before the phone bill. The company collecting it has matched the same name to the same number, every month, for years. Right now that runs a voicemail service.',
            cta: 'Book a call',
            secondaryCta: 'See what runs today',
        },
        valueProps: [
            {
                status: 'IN PRODUCTION',
                title: 'The one surface a reseller owns outright',
                description:
                    'Wholesale rates, coverage and handsets are set by the network being resold. Voicemail is not. It is a subscriber-facing surface under the reseller\'s control, and nothing about it has changed since the answering machine.',
            },
            {
                status: 'IN DESIGN',
                title: 'The proof already exists. It is not usable yet.',
                description:
                    'A subscriber proved who they were at activation and proves it again with every payment. That record sits in a billing system where nothing else can reach it. Vouching for someone is a service a carrier is already qualified to perform.',
            },
            {
                status: 'IN DESIGN',
                title: 'What a vouched identity is worth',
                description:
                    'A rewards programme needs a surface subscribers open; voicemail that works is one. An account that charges to the phone bill needs an identity that holds; it is the same identity. Each step pays for the next.',
            },
        ],
        integration: {
            title: 'What the integration looks like',
            subtitle: 'Four steps, none of which change how calls reach the network.',
            steps: [
                {
                    number: '01',
                    status: 'IN PRODUCTION',
                    title: 'Point voicemail at us',
                    description:
                        'The switch forwards on busy, no-answer or unconditional — whatever it routes today. We answer as a terminating service. Origination, E911 and attestation stay where they are.',
                },
                {
                    number: '02',
                    status: 'IN PRODUCTION',
                    title: 'Greet, record, transcribe',
                    description:
                        'Subscribers record their own greeting, or take a branded one. Every message is transcribed, so voicemail becomes something read at a glance rather than dialled into.',
                },
                {
                    number: '03',
                    status: 'IN PRODUCTION',
                    title: 'Messages land in an inbox',
                    description:
                        'Searchable, shareable, and answerable with a voice reply instead of a callback. Web today. A native subscriber app is not built yet.',
                },
                {
                    number: '04',
                    status: 'IN DESIGN',
                    title: 'Run it in your environment',
                    description:
                        'A dedicated instance rather than shared infrastructure, so residency and retention stay under one policy. The deployment model is the part still being designed, and it is the conversation worth having.',
                },
            ],
        },
        cta: {
            headline: 'Voicemail is the last thing on the roadmap. It should be the first.',
            subheadline:
                'Every subscriber has it. Nobody enjoys it. It is already being paid for.',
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
