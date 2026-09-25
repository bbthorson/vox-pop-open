'use client';

import { Lock } from 'lucide-react';
import type { FeatureId } from 'shared/types/features';
import { cn } from '@vox-pop/ui/lib/utils';
import { MetaLabel } from '@vox-pop/ui/components/ui/meta-label';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

/**
 * The pricing page is on the **marketing apex** (`voxpop.audio`, apps/public,
 * Astro) — not on this origin. apps/web runs on `inbox.voxpop.audio` and has no
 * `/pricing` route, so a relative `/pricing` href 404s in production while
 * looking perfectly fine in review.
 *
 * Same class of mistake as the retired `prompts.voxpop.audio` note in
 * `config/app.ts`: a relative link that silently points at a dead path once the
 * apps sit on separate hosts.
 */
const PRICING_URL = `${APP_CONFIG.PUBLIC_BASE_URL}/pricing`;

/**
 * The one upsell surface every tier gate renders.
 *
 * ## Why it's shared
 *
 * Step 3 of the consolidation checklist in
 * [`docs/feature-gates.md`](../../../../../../docs/feature-gates.md) asks that
 * gates "mirror the pricing page's visual register so every gate reads as one
 * product surface". A per-feature upsell written at each call site is how five
 * gates end up looking like five different products — and the lock-and-label
 * idiom here is lifted from `ChannelsOverview`, which had already invented it
 * independently. This makes that the shared one instead of the second one.
 *
 * ## Copy lives here, not on the server
 *
 * The 403 body carries a `message`, and a client *could* just echo it. It
 * shouldn't: the server's copy is a fallback for `curl` and for clients that
 * haven't implemented the branch. `TierRequiredError` carries a `feature` id
 * precisely so the client can render something better than a sentence written
 * for a log — a heading, a reason, and a link to buy.
 *
 * Keyed by `FeatureId`, so a new gated feature that reaches a client without
 * copy is a type error rather than an empty card.
 */

interface UpsellCopy {
    title: string;
    /** One sentence on what the feature does — the reason to want it. */
    body: string;
}

const COPY: Record<FeatureId, UpsellCopy> = {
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

interface FeatureUpsellProps {
    feature: FeatureId;
    /**
     * `card` — a standalone block replacing the feature (the default).
     * `inline` — a compact one-liner for a slot inside a denser panel.
     */
    variant?: 'card' | 'inline';
    className?: string;
}

export function FeatureUpsell({ feature, variant = 'card', className }: FeatureUpsellProps) {
    const copy = COPY[feature];

    if (variant === 'inline') {
        return (
            <p className={cn('inline-flex items-center gap-1.5 text-xs text-muted-foreground', className)}>
                <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>
                    {copy.title} is a{' '}
                    <a href={PRICING_URL} className="font-medium text-primary hover:underline">
                        Creator Pro
                    </a>{' '}
                    feature.
                </span>
            </p>
        );
    }

    return (
        <div
            className={cn(
                'rounded-lg border border-border/60 bg-secondary/30 p-4 space-y-2',
                className,
            )}
        >
            <MetaLabel as="p" className="inline-flex items-center gap-1.5">
                <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                Creator Pro
            </MetaLabel>
            <h4 className="text-sm font-semibold">{copy.title}</h4>
            <p className="text-sm text-muted-foreground leading-relaxed">{copy.body}</p>
            <a
                href={PRICING_URL}
                className="inline-block text-sm font-medium text-primary hover:underline"
            >
                See plans →
            </a>
        </div>
    );
}
