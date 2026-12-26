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
        'How to set up Vox Pop, collect voice replies, and manage them. If you’re new, start at the top.',
};

export const helpArticles: HelpArticle[] = [
    {
        slug: 'getting-started',
        title: 'Getting started with Vox Pop',
        summary: 'Sign in, find your public page, and learn the three steps.',
        intro:
            'You ask a question and listeners answer it by voice. They don’t need an app or a new account. Here’s how to get set up.',
        sections: [
            {
                heading: 'Create your account',
                body: [
                    'Sign in with your Bluesky handle, or any other ATmosphere account. That’s the only way to sign in, and it means you use an account you already have instead of another password. "Where your account lives" explains how this works.',
                    'You don’t need a credit card. The free plan includes unlimited prompts and replies.',
                    `Your public page uses the handle you sign in with, like ${PUBLIC_HOST}/@yourshow.bsky.social. Your prompts live there.`,
                ],
            },
            {
                heading: 'The core loop',
                body: ['It works in three steps:'],
                list: [
                    'Ask a question from your dashboard. This is your prompt.',
                    'Share it: paste the widget on your site, put the link in your show notes, or post it on social.',
                    'Collect replies. Listeners record, then confirm who they are with a Bluesky account or a code we text them. You listen, read the transcripts, and download the ones you want.',
                ],
            },
        ],
    },
    {
        slug: 'where-your-account-lives',
        title: 'Where your account lives',
        summary: 'Why sign-in asks for a handle instead of a password, and what that means for the account.',
        intro:
            'Vox Pop doesn’t have a signup form or a password field. You sign in by proving you control a handle on the ATmosphere, the open network Bluesky runs on. Here’s what that means.',
        sections: [
            {
                heading: 'What the ATmosphere is',
                body: [
                    'The ATmosphere is the set of services built on the AT Protocol. Bluesky is the biggest and hosts nearly every account today, but anyone can run a server: the protocol is open and the server software is open source. The server that holds an account is called a PDS (personal data server).',
                    'An account on any of those servers can sign in to Vox Pop.',
                ],
            },
            {
                heading: 'What signing in actually does',
                body: [
                    'You type a handle. Vox Pop looks it up, finds the server that holds the account, and sends you there to approve the sign-in. You enter your password on that server. Vox Pop never sees it or stores it, so there’s no Vox Pop password to reset or leak.',
                    'What comes back is confirmation that the account is yours. Vox Pop can’t post to it unless you turn that on yourself in Settings.',
                    `Your handle is also the address of your public page: ${PUBLIC_HOST}/@yourname.bsky.social. If you change your handle on the network, sign in again and Vox Pop picks up the new one.`,
                ],
            },
            {
                heading: 'Why it works this way',
                body: [
                    'Vox Pop didn’t issue your account, so Vox Pop can’t take it away. The same handle works in every other app on the network.',
                    'The platform underneath Vox Pop is Antiphony, which stores the audio and produces the transcripts. It’s open source under the MIT license, so anyone can run it. The idea is the same as with sign-in: the parts your show depends on shouldn’t depend on one company staying around.',
                ],
            },
            {
                heading: 'If you do not have an account yet',
                body: [
                    'Create one at bsky.app. It takes a minute, and you’ll get a handle like yourname.bsky.social. That’s what you type on the Vox Pop sign-in page.',
                    'If you run your own server or signed up somewhere else on the network, it works the same way. Use your full handle, including the domain.',
                ],
            },
        ],
    },
    {
        slug: 'create-your-first-prompt',
        title: 'Create your first prompt',
        summary: 'Write a question people want to answer, then publish it.',
        intro:
            'A prompt is the question you put to your audience. The ones that work best are specific, a little provocative, and easy to answer in under a minute.',
        sections: [
            {
                heading: 'Write the question',
                body: [
                    'From your dashboard, choose New prompt and type your question. Keep it conversational. "What’s the worst dating advice you’ve ever followed?" gets far better replies than "Share your thoughts on dating."',
                ],
                list: [
                    'Be specific. People answer narrow questions more easily.',
                    'Ask for a story instead of an opinion. Stories are better to listen to.',
                    'If length matters, say so ("in 30 seconds…").',
                ],
            },
            {
                heading: 'Publish and find your link',
                body: [
                    `Publishing puts the prompt on your public page (${PUBLIC_HOST}/@yourname.bsky.social), unless you choose to keep it off your profile. Every prompt gets its own link and an embeddable widget.`,
                ],
            },
            {
                heading: 'Close a prompt',
                body: [
                    'Archive a prompt to stop new replies. Its page goes offline and you keep the replies you already have. You can make it live again later.',
                    'You can’t change a prompt’s wording after you publish it. Archive it and publish a new one instead.',
                ],
            },
        ],
    },
    {
        slug: 'collect-and-manage-replies',
        title: 'Collect & manage replies',
        summary: 'Listen to, read, search and download the replies in your inbox.',
        intro:
            'Every reply lands in your inbox and gets a transcript. That’s where you listen and decide what to do with each one.',
        sections: [
            {
                heading: 'How listeners reply',
                body: [
                    'Listeners tap record on your prompt, speak, and submit. Before the reply is sent, they confirm who they are with a Bluesky account or a one-time code we text to their phone. That helps keep out spam and tells you who replied. Texted codes only work for +1 numbers, like the US and Canada, right now.',
                    'They don’t need to download an app or sign up for anything new.',
                ],
            },
            {
                heading: 'Work your inbox',
                list: [
                    'Listen in the browser without downloading anything.',
                    'Search the transcripts to find a reply you remember.',
                    'Archive replies you’re done with.',
                    'Add private notes to a reply for your own reference.',
                    'Download the audio as an MP3 and drop it into your editor.',
                ],
            },
            {
                heading: 'Privacy & consent',
                body: [
                    'When someone submits a reply, they give you a license to use that recording in your content. Someone who replied with their phone number can delete that reply at /account. Anyone else can email us and we’ll help. You’re responsible for how you use listener data. The Terms have the details.',
                ],
            },
        ],
    },
    {
        slug: 'listener-crm',
        title: 'Your listener CRM',
        summary: 'Everyone who replies becomes a contact you can look back on.',
        intro:
            'Everyone who replies becomes a contact in Relationships. Over time that adds up to a list of the listeners who cared enough to record something.',
        sections: [
            {
                heading: 'People & history',
                body: [
                    'Open any contact to see every reply they’ve sent you, when they first replied, and how often they come back. Add notes and tags to keep track of who’s who.',
                ],
            },
            {
                heading: 'Your data is yours',
                body: [
                    'You can download any reply’s audio from your inbox, export all reply audio in bulk through the preview API at /developers, and email us to have your account and its data erased. There’s no way to export your whole contact list yet. When there is, it’ll be free on every plan.',
                ],
            },
        ],
    },
    {
        slug: 'embed-on-your-site',
        title: 'Embed on your site',
        summary: 'Add a recording widget to any page with two lines of code.',
        intro:
            'The easiest way to collect replies is to put the recorder on your own website, where your listeners already go. The widget works on any site you can paste HTML into.',
        sections: [
            {
                heading: 'Paste the widget',
                body: [
                    'Copy the embed snippet from a prompt and paste it into your page. It’s two lines of HTML with no build step, and it works on WordPress, Squarespace, Ghost, plain HTML, or anywhere else you can paste markup.',
                ],
            },
            {
                heading: 'Auto-embeds (oEmbed)',
                body: [
                    'Prompt links support oEmbed, so a site or tool that looks for it can turn a pasted link into the recorder without the snippet. Whether that happens is up to the tool. Most chat apps show a preview image and a link instead.',
                ],
            },
            {
                heading: 'For developers',
                body: [
                    'The audio layer underneath Vox Pop is Antiphony, an open-source platform with its own documentation. Alongside the widget and oEmbed, our developer documentation at /developers covers the preview export API and authentication.',
                ],
            },
        ],
    },
    {
        slug: 'share',
        title: 'Share',
        summary: 'Promote prompts with shareable links.',
        intro:
            'Once a prompt is live, get it in front of people. Every prompt has its own link.',
        sections: [
            {
                heading: 'Share links',
                body: [
                    'Drop the link in show notes, a newsletter or a post. Anywhere that shows link previews will show a card with your question on it.',
                ],
            },
        ],
    },
    {
        slug: 'account-and-billing',
        title: 'Account & billing basics',
        summary: 'Plans, what is free, and managing your account.',
        intro:
            'Collecting voice replies is free. Here’s what the free plan includes, what’s planned for paid plans, and how to manage your account.',
        sections: [
            {
                heading: 'What the free plan includes',
                list: [
                    'Unlimited prompts and replies.',
                    'The website widget and oEmbed support.',
                    'Listener verification with Bluesky or a texted code.',
                    'Automatic transcription on every reply.',
                    'Audio playback and MP3 download.',
                    'A basic listener CRM.',
                ],
            },
            {
                heading: 'Paid plans',
                body: [
                    'Transcription is on the free plan and will stay there, since it’s how you get through a hundred replies without playing every one.',
                    'Paid plans for bigger shows and teams are on the way, but none of them are for sale yet. A few features, like AI reply scoring and call forwarding, are part of those plans.',
                ],
            },
            {
                heading: 'Managing your account',
                body: [
                    `You can update your profile at any time from Settings. Deleting your account there deactivates it: your prompts are archived, your public page goes away and you can’t sign in again, but nothing is erased. To have your recordings and data erased, email ${APP_CONFIG.SUPPORT_EMAIL}. The Privacy Policy explains what that covers.`,
                ],
            },
        ],
    },
];

export function getHelpArticle(slug: string): HelpArticle | undefined {
    return helpArticles.find((a) => a.slug === slug);
}
