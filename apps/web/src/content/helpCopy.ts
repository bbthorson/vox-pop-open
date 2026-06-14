/**
 * Creator-facing help / getting-started content.
 *
 * Mirrors the `landingCopy.ts` / `plans.ts` pattern: copy lives here as data,
 * and the `/help` routes render it. This is the END-USER (creator) help center
 * — distinct from the developer/open-core API docs, which live on the canonical
 * Starlight site (see `APP_CONFIG.DOCS_URL`).
 *
 * To add an article: append an entry to `helpArticles`. The index page and the
 * `/help/[slug]` renderer pick it up automatically. `icon` must be one of the
 * keys wired up in the help index's icon map.
 */

export type HelpIcon =
    | 'Rocket'
    | 'Mic'
    | 'Inbox'
    | 'Users'
    | 'Code'
    | 'Share2'
    | 'CreditCard';

export interface HelpSection {
    heading: string;
    /** One or more paragraphs. */
    body?: string[];
    /** Optional bullet list rendered after the paragraphs. */
    list?: string[];
}

export interface HelpArticle {
    slug: string;
    title: string;
    /** One-line summary shown on the help index cards. */
    summary: string;
    icon: HelpIcon;
    /** Lead paragraph under the article title. */
    intro: string;
    sections: HelpSection[];
}

export const helpIntro = {
    title: 'Help Center',
    subtitle:
        'Everything you need to set up Vox Pop, collect voice replies from your audience, and turn them into content. New here? Start with the basics and work down.',
};

export const helpArticles: HelpArticle[] = [
    {
        slug: 'getting-started',
        title: 'Getting started with Vox Pop',
        summary: 'Create your account, claim your handle, and understand the core loop.',
        icon: 'Rocket',
        intro:
            'Vox Pop turns passive listeners into an active conversation. You ask a question, your audience replies with a studio-quality voice message — no app, no account, no friction. Here is the five-minute version.',
        sections: [
            {
                heading: 'Create your account',
                body: [
                    'Sign up with your email or your Bluesky handle. There is no credit card required — the free tier includes unlimited prompts and replies.',
                    'During onboarding you will claim a handle (for example, @yourshow). That handle is the home for your public prompts and your RSS feed, and it travels with you thanks to open, portable identity.',
                ],
            },
            {
                heading: 'The core loop',
                body: ['Vox Pop is three steps, start to finish:'],
                list: [
                    'Ask a question from your dashboard — your prompt.',
                    'Share it: paste the embed widget on your site, drop the link in your show notes, or post it to social.',
                    'Collect replies: listeners verify their phone number once, then record. You listen, rate, and download the winners.',
                ],
            },
            {
                heading: 'What to do next',
                body: [
                    'Post your first prompt (see "Create your first prompt"), then put it where your audience already is by embedding the widget on your site or sharing the link.',
                ],
            },
        ],
    },
    {
        slug: 'create-your-first-prompt',
        title: 'Create your first prompt',
        summary: 'Write a question that gets great replies, then publish it.',
        icon: 'Mic',
        intro:
            'A prompt is the question you put to your audience. The best prompts are specific, a little provocative, and easy to answer in under a minute.',
        sections: [
            {
                heading: 'Write the question',
                body: [
                    'From your dashboard, choose New Prompt and type your question. Keep it conversational — "What is the worst dating advice you have ever followed?" pulls far better than "Share your thoughts on dating."',
                ],
                list: [
                    'Be specific — a narrow question gets a confident answer.',
                    'Invite a story, not an opinion — stories make great audio.',
                    'Set expectations on length if it matters ("in 30 seconds…").',
                ],
            },
            {
                heading: 'Publish and find your link',
                body: [
                    'Publishing makes the prompt live at your public page (voxpop.app/@yourhandle). Every prompt gets its own shareable URL and an embeddable widget.',
                ],
            },
            {
                heading: 'Edit or close a prompt',
                body: [
                    'You can edit a prompt’s text any time, or close it to stop accepting new replies while keeping the ones you already have.',
                ],
            },
        ],
    },
    {
        slug: 'collect-and-manage-replies',
        title: 'Collect & manage replies',
        summary: 'Listen, rate, tag, and download audio from your Voice Inbox.',
        icon: 'Inbox',
        intro:
            'Every reply lands in your Voice Inbox — one organized feed of audio from your audience. This is where you turn raw replies into content.',
        sections: [
            {
                heading: 'How listeners reply',
                body: [
                    'Listeners tap record on your prompt, speak, and submit. They verify their phone number with a one-time SMS code the first time — this keeps out spam and gives you a verified contact for everyone who responds.',
                    'No app download and no account creation is required on their side.',
                ],
            },
            {
                heading: 'Work your inbox',
                list: [
                    'Listen in-browser, no downloads needed to triage.',
                    'Rate and tag replies so the best ones rise to the top.',
                    'Add private notes to a reply for your own production workflow.',
                    'Download the audio (WebM) and drag it straight into your edit.',
                ],
            },
            {
                heading: 'Privacy & consent',
                body: [
                    'When someone submits a reply they grant you a license to use that recording in your content. Repliers can delete their own replies at any time. You are responsible for how you use listener data — see the Terms for the details.',
                ],
            },
        ],
    },
    {
        slug: 'listener-crm',
        title: 'Your listener CRM',
        summary: 'Turn repliers into a database of your most engaged fans.',
        icon: 'Users',
        intro:
            'Every person who replies becomes a verified contact. Over time that builds into a first-party database of your super-fans — the people who care enough to pick up the mic.',
        sections: [
            {
                heading: 'People & history',
                body: [
                    'Open any contact to see their full reply history with you, when they first engaged, and how often they come back. Add notes and tags to keep track of who is who.',
                ],
            },
            {
                heading: 'Why first-party data matters',
                body: [
                    'RSS is great for distribution but tells you almost nothing about who is listening. Because Vox Pop captures a verified phone identity, you own a direct line to your audience instead of renting attention on someone else’s platform.',
                ],
            },
            {
                heading: 'Your data is portable',
                body: [
                    'You can export your audio and listener data any time. You own your audience — Vox Pop just helps you collect and manage it.',
                ],
            },
        ],
    },
    {
        slug: 'embed-on-your-site',
        title: 'Embed on your site',
        summary: 'Add a recording widget to any page with two lines of code.',
        icon: 'Code',
        intro:
            'The fastest way to collect replies is to put the recorder where your audience already is — your own website. The embed widget works on every platform and adapts to your site’s look.',
        sections: [
            {
                heading: 'Paste the widget',
                body: [
                    'Copy the embed snippet from a prompt and drop it into your page. It is a small web component — two lines, no build step — and works on WordPress, Squarespace, Ghost, plain HTML, and anywhere else you can paste markup.',
                ],
            },
            {
                heading: 'Auto-embeds (oEmbed)',
                body: [
                    'Paste a prompt link into Slack, Discord, Notion, or WordPress and it unfurls into a rich, playable embed automatically via oEmbed — no snippet required.',
                ],
            },
            {
                heading: 'For developers',
                body: [
                    'Vox Pop is open core: the recording, messaging, embeds, and a full public REST API are open source, so you can build your own experiences on top of it. Full API and self-hosting docs live on the developer docs site.',
                ],
            },
        ],
    },
    {
        slug: 'share-and-rss',
        title: 'Share & RSS',
        summary: 'Promote prompts with links, social videos, and a standard feed.',
        icon: 'Share2',
        intro:
            'Once a prompt is live, get it in front of people. Vox Pop gives you a shareable link, branded social videos, and an open RSS feed.',
        sections: [
            {
                heading: 'Share links & social videos',
                body: [
                    'Every prompt and reply has its own URL you can drop in show notes, a newsletter, or a post. You can also generate branded waveform videos from any prompt or reply and share them to Instagram, TikTok, or X in one click.',
                ],
            },
            {
                heading: 'Your RSS feed',
                body: [
                    'Every creator gets a standards-compliant RSS feed, so your content shows up in podcast apps and feed readers instead of being trapped behind a proprietary API. It is on by default — no setup needed.',
                ],
            },
        ],
    },
    {
        slug: 'account-and-billing',
        title: 'Account & billing basics',
        summary: 'Plans, what is free, and managing your account.',
        icon: 'CreditCard',
        intro:
            'Vox Pop is free to start and stays free for the core workflow. Here is what is included and how to manage your account.',
        sections: [
            {
                heading: 'What the free tier includes',
                list: [
                    'Unlimited prompts and replies.',
                    'The embeddable widget and oEmbed unfurls.',
                    'SMS verification for every replier.',
                    'A basic listener CRM and your RSS feed.',
                ],
            },
            {
                heading: 'Paid plans',
                body: [
                    'Creator Pro and Business tiers add AI features (transcription, summaries), advanced analytics, and team collaboration. See the Pricing page for the current breakdown.',
                ],
            },
            {
                heading: 'Managing your account',
                body: [
                    'You can update your profile, export your data, or delete your account at any time from Settings. Deleting your account removes your data in line with our Privacy Policy.',
                ],
            },
            {
                heading: 'Still stuck?',
                body: [
                    'If you can’t find an answer here, reach out and we’ll help.',
                ],
            },
        ],
    },
];

export function getHelpArticle(slug: string): HelpArticle | undefined {
    return helpArticles.find((a) => a.slug === slug);
}
