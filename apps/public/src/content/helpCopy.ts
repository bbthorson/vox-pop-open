import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

const PUBLIC_HOST = APP_CONFIG.PUBLIC_BASE_URL.replace(/^https?:\/\//, '');

interface HelpSection {
    heading: string;
    body?: string[];
    list?: string[];
}

interface HelpArticle {
    slug: string;
    title: string;
    summary: string;
    intro: string;
    sections: HelpSection[];
}

export const helpIntro = {
    title: 'Help Center',
    subtitle:
        'How to set up Vox Pop, collect voice replies, and decide what to do with them. New here? Start with the basics and work down.',
};

export const helpArticles: HelpArticle[] = [
    {
        slug: 'getting-started',
        title: 'Getting started with Vox Pop',
        summary: 'Create your account, claim your handle, and understand the core loop.',
        intro:
            'You ask a question; listeners answer it in their own voices — no app and no account on their side. Here is the five-minute version.',
        sections: [
            {
                heading: 'Create your account',
                body: [
                    'Sign in with your Bluesky handle — or any ATmosphere account. That is the only way in, and it means the account is one you already hold rather than another password to remember. "Where your account lives" explains what that network is and why sign-in works this way.',
                    'There is no credit card required; the free tier includes unlimited prompts and replies.',
                    'During onboarding you will claim a handle (for example, @yourshow). That handle is the home for your public prompts, and it travels with you.',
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
        slug: 'where-your-account-lives',
        title: 'Where your account lives',
        summary: 'Why sign-in asks for a handle instead of a password, and what that means for the account.',
        intro:
            'Vox Pop has no signup form and no password field. Signing in means proving you control a handle on the ATmosphere — the open network Bluesky runs on. Here is what that is, and why it is set up this way.',
        sections: [
            {
                heading: 'What the ATmosphere is',
                body: [
                    'The ATmosphere is the set of services built on the AT Protocol. Bluesky is the largest of them and is where nearly every account lives today, but it is one host among many: the protocol is open, the server software is open source, and anyone can run a server. The server holding an account is called a PDS — a personal data server.',
                    'An account on any of those hosts signs into Vox Pop. Nothing here checks which one a handle resolves to.',
                ],
            },
            {
                heading: 'What signing in actually does',
                body: [
                    'You type a handle. Vox Pop looks it up, finds the server holding that account, and sends you there to approve the sign-in. The password is entered on that server. Vox Pop never sees it and never stores one, so there is no password here to reset and none to leak.',
                    'What comes back is permission to act as that account, and nothing else.',
                    'This is a different handle from the one claimed during onboarding. The sign-in handle identifies the account on the network; the Vox Pop handle (@yourshow) is the public address prompts are published at.',
                ],
            },
            {
                heading: 'Why it works this way',
                body: [
                    'The account is not one Vox Pop issued, which means it is not one Vox Pop can take away. The same handle signs into every other app built on the network.',
                    'The platform underneath Vox Pop — Antiphony, which stores the audio and produces the transcripts — is open source under the MIT licence and can be run by anyone. Same principle one layer down: the parts a show depends on should not be parts a single company has to keep operating.',
                ],
            },
            {
                heading: 'If you do not have an account yet',
                body: [
                    'Create one at bsky.app. It takes a minute, and the handle it gives you — yourname.bsky.social — is what you type on the Vox Pop sign-in page.',
                    'If you already run your own server, or would rather sign up elsewhere on the network, that works the same way. Use the full handle, including the domain.',
                ],
            },
        ],
    },
    {
        slug: 'create-your-first-prompt',
        title: 'Create your first prompt',
        summary: 'Write a question that gets great replies, then publish it.',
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
                    `Publishing makes the prompt live on your public page (${PUBLIC_HOST}/@yourhandle). Every prompt gets its own shareable URL and an embeddable widget.`,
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
        intro:
            'Every reply lands in your Voice Inbox — one feed of audio, transcribed on arrival. This is where replies get listened to, rated, and decided about.',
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
                    'Download the audio as MP3 and drag it straight into your edit.',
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
        summary: 'Everyone who replies becomes a verified contact with a history.',
        intro:
            'Every person who replies becomes a verified contact. Over time that builds into a first-party contact list of the people who care enough to pick up the mic.',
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
                heading: 'Your data is yours',
                body: [
                    'You can download any reply\'s audio from your inbox, and delete your account and its data at any time from Settings. Bulk export of your whole contact list is in the works. You own your audience — Vox Pop just helps you collect and manage it.',
                ],
            },
        ],
    },
    {
        slug: 'embed-on-your-site',
        title: 'Embed on your site',
        summary: 'Add a recording widget to any page with two lines of code.',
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
                    'The audio layer underneath Vox Pop is Antiphony — open-source call-and-response infrastructure with its own documentation. A public Vox Pop API is on the roadmap; until it lands, the embed widget and oEmbed are the supported integration points.',
                ],
            },
        ],
    },
    {
        slug: 'share',
        title: 'Share',
        summary: 'Promote prompts with shareable links.',
        intro:
            'Once a prompt is live, get it in front of people. Vox Pop gives every prompt and reply its own shareable link.',
        sections: [
            {
                heading: 'Share links',
                body: [
                    'Every prompt and reply has its own URL you can drop in show notes, a newsletter, or a post. Paste it anywhere that unfurls links and it expands into a playable preview.',
                ],
            },
        ],
    },
    {
        slug: 'account-and-billing',
        title: 'Account & billing basics',
        summary: 'Plans, what is free, and managing your account.',
        intro:
            'Everything shipping today is on the free tier. Here is what that includes, what is planned above it, and how to manage an account.',
        sections: [
            {
                heading: 'What the free tier includes',
                list: [
                    'Unlimited prompts and replies.',
                    'The embeddable widget and oEmbed unfurls.',
                    'SMS verification for every replier.',
                    'Automatic transcription on every reply.',
                    'Raw audio playback and download.',
                    'A basic listener CRM.',
                ],
            },
            {
                heading: 'Paid plans',
                body: [
                    'Transcription is on the free tier and stays there — it is how a hundred replies get skimmed instead of played. The paid tiers sit above it: AI summaries and sentiment, studio denoising, custom branding, contact export, and team collaboration.',
                    'None of them are purchasable yet and no prices have been set. A dial-in phone number is bought separately on the free tier; Creator Pro includes one. See the Pricing page for what is planned.',
                ],
            },
            {
                heading: 'Managing your account',
                body: [
                    'You can update your profile or delete your account at any time from Settings. Deleting your account removes your data in line with our Privacy Policy.',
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
