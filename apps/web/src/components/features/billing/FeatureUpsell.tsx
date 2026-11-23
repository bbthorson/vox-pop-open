'use client';

import { Lock } from 'lucide-react';
import type { FeatureId } from 'shared/types/features';
import { FEATURE_UPSELL_COPY } from 'shared/types/feature-upsell';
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
 * The words come from `FEATURE_UPSELL_COPY` in `@vox-pop/shared`, which
 * apps/mobile's `FeatureUpsell` reads too — so a gate pitches the same feature
 * the same way on both. That module explains why the copy is the client's
 * rather than the server's.
 */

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
    const copy = FEATURE_UPSELL_COPY[feature];

    if (variant === 'inline') {
        return (
            <p className={cn('inline-flex items-center gap-1.5 text-xs text-muted-foreground', className)}>
                <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>
                    {copy.title} is part of{' '}
                    <a href={PRICING_URL} className="font-medium text-primary hover:underline">
                        Creator Pro
                    </a>{' '}
                    (coming soon).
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
                Creator Pro · Coming soon
            </MetaLabel>
            <h4 className="text-sm font-semibold">{copy.title}</h4>
            <p className="text-sm text-muted-foreground leading-relaxed">{copy.body}</p>
            <p className="text-xs text-muted-foreground">
                Creator Pro isn’t on sale yet.{' '}
                <a
                    href={PRICING_URL}
                    className="font-medium text-primary hover:underline"
                >
                    See what’s included →
                </a>
            </p>
        </div>
    );
}
