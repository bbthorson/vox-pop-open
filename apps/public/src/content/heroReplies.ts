/**
 * The three replies the homepage hero plays.
 *
 * ⚠️ PLACEHOLDERS. These clips are synthesized with macOS `say` so the hero
 * could be built and felt before real recordings exist. They are labelled as
 * samples on the page. Replace each entry — audio under apps/public/public/hero/,
 * transcript, name, duration and peaks — with a real, permissioned listener
 * reply before this ships to master. Peaks: 48 RMS buckets, 0–1, computed from
 * the source PCM (see the note in HeroPlayer.tsx for the one-liner).
 *
 * Copy per docs/voice.md: these are transcripts, so they are the one place on
 * the site where a person speaks in their own words and none of the rules apply.
 */
export interface HeroReply {
    id: string;
    /** First name and initial — the inbox shows the verified person; the hero shows a person, not a record. */
    who: string;
    /** Where the reply came in: matters because "any way in" is a claim the hero proves. */
    source: 'phone' | 'web widget' | 'share link';
    /** Display duration, m:ss. */
    duration: string;
    audioUrl: string;
    transcript: string;
    peaks: number[];
}

export const heroPrompt = 'What was your worst first date?';

/** True while the entries below are synthesized stand-ins. Drives the sample label. */
export const HERO_REPLIES_ARE_PLACEHOLDERS = true;

export const heroReplies: HeroReply[] = [
    {
        id: 'mary',
        who: 'Mary H.',
        source: 'phone',
        duration: '0:11',
        audioUrl: '/hero/mary.m4a',
        transcript:
            'Okay so my worst first date — we went to a trivia night, and he corrected the host. Twice. Out loud. I married him, obviously, but I want it on the record that I noticed.',
        peaks: [0.62,0.73,1,0.83,0.48,0.7,0.64,0.44,0.03,0.96,0.67,0.59,0.87,0.95,0.39,0.33,0.88,0.72,0.59,0.67,0.63,0.14,0,0.72,0.51,0.09,0.62,0.7,0.37,0.31,0.96,0.85,0.73,0.25,0.66,0.83,0.55,0.28,0.53,0.82,0.84,0.88,0.84,0.65,0.76,0.99,0.74,0.22],
    },
    {
        id: 'dev',
        who: 'Dev P.',
        source: 'web widget',
        duration: '0:09',
        audioUrl: '/hero/dev.m4a',
        transcript:
            'You asked who won the debate. Nobody won the debate. But the moderator’s face when the mic cut out for the third time — that won. That should be the clip.',
        peaks: [0.93,0.73,0.17,1,0.75,0.71,0.7,0.23,0.07,0.37,0.88,0.99,0.89,0.74,0.66,0.42,0.09,0.06,0.65,0.91,0.94,0.86,0.7,0.82,0.42,0.81,0.87,0.37,0.7,0.67,0.58,0.61,0.87,0.41,0.47,0.12,0.03,0.51,0.58,0.54,0.09,0,0.66,0.53,0.87,0.76,0.49,0.23],
    },
    {
        id: 'ada',
        who: 'Ada O.',
        source: 'share link',
        duration: '0:10',
        audioUrl: '/hero/ada.m4a',
        transcript:
            'Long-time listener, first time doing anything. I have never written in because I hate typing on my phone. But this? I can do this while I’m walking the dog. So. Hi.',
        peaks: [0.9,0.7,0.97,0.81,0.8,0.02,0.66,0.51,0.8,0.93,1,0.88,0.71,0.32,0.7,0.87,0.84,0.86,0.93,0.59,0.78,0.8,0.39,0.73,0.98,0.89,0.69,0.8,0.08,0.42,0.85,0.33,0.47,0.79,0.92,0.63,0.86,0.95,0.72,0.89,0.76,0.06,0.35,0.85,0.43,0.02,0.72,0.65],
    },
];
