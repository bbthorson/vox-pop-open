/**
 * The /pricing feature matrix — every plan, line by line.
 *
 * Voice per `docs/voice.md`: descriptions are flat statements of what the row
 * is, not what the reader will feel about it. Numbers appear only where a
 * real limit has been decided (the 200-SMS cap comes from `plans.ts`); no
 * invented quotas — the previous matrix quoted per-month minute bundles that
 * no spec had set, which is pricing vapour of exactly the kind the honest
 * pass removed from `plans.ts`.
 *
 * Status is carried at the COLUMN level (`RateMatrix.astro` renders the
 * not-yet-available mark under each unbuyable plan's name), so rows do not
 * hedge themselves — same rule as the value-prop marks on /growth and /mvno.
 *
 * Tier truth mirrors `content/plans.ts`; if a row and a plan disagree, the
 * plan file wins and this one is wrong.
 */

/** `true` = included, `false` = not on this rung, string = a stated limit. */
export type MatrixValue = boolean | string;

export interface MatrixRow {
    name: string;
    description?: string;
    hobby: MatrixValue;
    creatorPro: MatrixValue;
    business: MatrixValue;
    enterprise: MatrixValue;
}

export interface MatrixSection {
    category: string;
    rows: MatrixRow[];
}

export const PRICING_MATRIX: MatrixSection[] = [
    {
        category: 'Capture',
        rows: [
            {
                name: 'Web prompts',
                description: 'A written question, asked from the dashboard. Each one gets a URL and an embed code.',
                hobby: 'Unlimited',
                creatorPro: 'Unlimited',
                business: 'Unlimited',
                enterprise: 'Unlimited',
            },
            {
                name: 'Voice replies',
                description: 'Recorded in the browser. No app, no account — a phone number and forty seconds.',
                hobby: 'Unlimited',
                creatorPro: 'Unlimited',
                business: 'Unlimited',
                enterprise: 'Unlimited',
            },
            {
                name: 'Website widget',
                description: 'Two lines of HTML on any page that takes it.',
                hobby: true,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
            {
                name: 'SMS verification',
                description: 'Every reply confirms a phone number with a one-time code.',
                hobby: true,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
        ],
    },
    {
        category: 'Audio and enrichment',
        rows: [
            {
                name: 'Transcription',
                description: 'Every reply transcribed on arrival, on every plan.',
                hobby: true,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
            {
                name: 'Transcript search',
                description: 'The inbox searches what was said, not just who said it.',
                hobby: true,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
            {
                name: 'Studio denoising',
                description: 'Background noise, hum and room echo removed in the Antiphony pipeline.',
                hobby: false,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
            {
                name: 'Summaries and quotes',
                description: 'AI summaries, sentiment and quote extraction across a prompt’s whole feed.',
                hobby: false,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
        ],
    },
    {
        category: 'Telephony',
        rows: [
            {
                name: 'Dial-in hotline',
                description: 'A phone number listeners can call or text. Numbers carry a recurring cost and are bought per number on the free tier.',
                hobby: 'Bought separately',
                creatorPro: 'One number included',
                business: 'One per show',
                enterprise: 'Carrier-scale',
            },
            {
                name: 'SMS reply-back',
                description: 'Text a listener straight from the inbox their reply landed in.',
                hobby: false,
                creatorPro: '200 / month',
                business: '1,000 / month',
                enterprise: 'By agreement',
            },
        ],
    },
    {
        category: 'Branding and export',
        rows: [
            {
                name: 'Widget branding',
                description: 'The widget in the page’s colours, without the Vox Pop mark.',
                hobby: false,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
            {
                name: 'CSV contact export',
                description: 'The verified contact list, phone numbers and notes, as a file.',
                hobby: false,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
        ],
    },
    {
        category: 'Teams and infrastructure',
        rows: [
            {
                name: 'Ad-platform sync',
                description: 'The verified list pushed to Meta and Google as a custom audience.',
                hobby: false,
                creatorPro: false,
                business: true,
                enterprise: true,
            },
            {
                name: 'Shared inbox and roles',
                description: 'Hosts, producers and editors in one workspace, with who-can-publish decided per role.',
                hobby: false,
                creatorPro: false,
                business: true,
                enterprise: true,
            },
            {
                name: 'Dedicated tenant',
                description: 'A single-tenant database and store, so residency and retention sit under one policy.',
                hobby: false,
                creatorPro: false,
                business: false,
                enterprise: true,
            },
            {
                name: 'Custom domain',
                description: 'Capture pages served from the operator’s own domain.',
                hobby: false,
                creatorPro: false,
                business: false,
                enterprise: true,
            },
        ],
    },
];
