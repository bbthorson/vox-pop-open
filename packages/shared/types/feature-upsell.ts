import type { FeatureId } from './features';

/**
 * What every tier gate says when it turns someone away: one heading and one
 * sentence per gated feature.
 *
 * ## Why it lives here
 *
 * apps/web (`FeatureUpsell.tsx`) and apps/mobile (`FeatureUpsell.tsx`) both
 * render an upsell in place of a gated control. Before this module the copy sat
 * in web's component, and a mobile port would have re-typed it — at which point
 * the same paid feature is pitched two different ways depending on which device
 * you hold. Only the strings are shared; each platform keeps its own layout,
 * the same split `prompt-share.ts` makes.
 *
 * ## Copy lives on the client, not the server
 *
 * A `TierRequiredError` carries a `message`, and a client *could* echo it. It
 * shouldn't: the server's prose is a fallback for `curl` and for clients that
 * haven't implemented the branch. The error carries a `feature` id precisely so
 * a client can look the copy up here instead.
 *
 * Keyed by `FeatureId`, so a new gated feature without copy is a type error
 * rather than an empty card.
 */

export interface FeatureUpsellCopy {
    title: string;
    /** One sentence on what the feature does — the reason to want it. */
    body: string;
}

export const FEATURE_UPSELL_COPY: Record<FeatureId, FeatureUpsellCopy> = {
    'telephony.call-forwarding': {
        title: 'Take calls in your inbox',
        body: 'Route your phone into Vox Pop so missed calls arrive as voice replies, transcribed and ready to triage.',
    },
    'telephony.dedicated-numbers': {
        title: 'Get your own hotline',
        body: 'A dedicated number listeners dial directly, instead of sharing the common forwarding line.',
    },
    'enrichment.ai-metadata': {
        title: 'AI summaries & insights',
        body: 'Sentiment, energy, engagement scoring, and a summary on every reply — so you can find the good ones without listening to all of them.',
    },
    'audio.voice-isolation': {
        title: 'Noise removal',
        body: 'Strip background noise and room echo from your prompt recordings.',
    },
    'organizations.create': {
        title: 'Share an inbox with your team',
        body: 'Add editors, moderators, and producers, each with their own role.',
    },
    'mobile.capture-all-calling': {
        title: 'Never miss a call',
        body: 'Unconditional forwarding turns every unanswered call into a screened voicemail.',
    },
    'mobile.scheduled-callbacks': {
        title: 'Schedule a callback',
        body: 'Propose a time and let Vox Pop bridge the call between you and the caller.',
    },
};
