'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import type { ChannelsResponse, ChannelView, ChannelState } from 'shared/types/channels';
import { Loader2, ArrowRight, Lock } from 'lucide-react';

/**
 * Channels overview — the inbound status strip (Phase 1 of specs/channels.md).
 * Read-only presentation over the `GET /users/me/channels` read-model: status
 * pills plus a Configure affordance linking to the per-channel control.
 *
 * **Lives on the settings hub**, not inside Call routing. It answers "where can
 * replies reach me right now?" across *every* inbound channel — web capture and
 * Bluesky replies as much as the phone — which is a question about the account,
 * not about telephony. Sitting inside one section's page made two of its three
 * rows read as strays.
 *
 * Only the INBOUND section renders (2026-07-21). Outbound distribution is a
 * per-prompt share button rather than a configured channel, so its section is
 * hidden; the full inbound/outbound model remains the documented target in
 * specs/channels.md. Phase 2 folds the real config screens into these rows.
 */

// Channels that have an existing inline control somewhere in settings.
// Configure links to that control until Phase 2 inlines the config here.
//
// These are full paths, not bare fragments: settings is a hub with a route per
// section now, and this strip renders on the hub itself, so every target is on
// another page. A bare `#channel-phone` would silently no-op.
//
// `bluesky-publishing` used to have an entry here and never used it: it is
// `direction: 'outbound'`, and only `data.inbound` is rendered (see the note at
// the bottom of this file). Restore it alongside the outbound section, not
// before.
const CONFIGURE_HREFS: Partial<Record<ChannelView['type'], string>> = {
    phone: '/settings/calls#channel-phone',
};

// Generic state → pill colour + label. `error`/`active` may carry a
// channel-specific detail string that overrides the default label.
const STATE_PRESENTATION: Record<ChannelState, { dot: string; label: string }> = {
    active: { dot: 'bg-success', label: 'Active' },
    pending: { dot: 'bg-warning', label: 'Pending' },
    disabled: { dot: 'bg-muted-foreground/40', label: 'Off' },
    unconfigured: { dot: 'bg-muted-foreground/40', label: 'Not set up' },
    error: { dot: 'bg-destructive', label: 'Needs attention' },
    'coming-soon': { dot: 'bg-muted-foreground/20', label: 'Soon' },
};

function StatusPill({ channel }: { channel: ChannelView }) {
    const base = STATE_PRESENTATION[channel.state];
    return (
        <span className="inline-flex flex-shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className={`h-2 w-2 rounded-full ${base.dot}`} aria-hidden />
            {base.label}
        </span>
    );
}

/**
 * `statusDetail` is free text from the connector (a verification failure reason,
 * or whatever wrote the config — a seed script's note included), so it is only
 * shown where it is actionable, and on its own wrapping line. Inside the pill it
 * had no width limit and squeezed the channel label down to "Ph…" on a phone.
 */
function actionableDetail(channel: ChannelView): string | null {
    if (channel.state !== 'error' && channel.state !== 'pending') return null;
    return channel.statusDetail || null;
}

function ChannelRow({ channel }: { channel: ChannelView }) {
    const href = CONFIGURE_HREFS[channel.type];
    const detail = actionableDetail(channel);

    // Right-hand affordance. Below `sm` it drops under the text instead of
    // competing with it for a 300px-wide row.
    let action: React.ReactNode = null;
    if (channel.gated) {
        action = (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                <Lock className="h-3 w-3" /> Creator Pro
            </span>
        );
    } else if (channel.configurable && href) {
        action = (
            <a
                href={href}
                className="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline"
            >
                Configure <ArrowRight className="h-3 w-3" />
            </a>
        );
    }

    return (
        <div className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <p className="text-sm font-medium text-foreground">{channel.label}</p>
                    <StatusPill channel={channel} />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">{channel.description}</p>
                {detail && <p className="text-xs text-warning mt-0.5 break-words">{detail}</p>}
            </div>
            {action && <div className="flex-shrink-0">{action}</div>}
        </div>
    );
}

function ChannelSection({ title, description, channels }: {
    title: string;
    description: string;
    channels: ChannelView[];
}) {
    return (
        <section className="space-y-3">
            <div>
                <h2 className="text-sm font-semibold text-foreground">{title}</h2>
                <p className="text-xs text-muted-foreground mt-0.5">{description}</p>
            </div>
            <div className="rounded-xl border border-border bg-card/50 px-4 sm:px-5 divide-y divide-border">
                {channels.map((c) => <ChannelRow key={c.type} channel={c} />)}
            </div>
        </section>
    );
}

export default function ChannelsOverview() {
    const authenticatedApi = useAuthenticatedApi();
    const [data, setData] = useState<ChannelsResponse | null>(null);
    const [error, setError] = useState(false);
    // Fetch the read-model exactly once. Guard against `authenticatedApi`
    // identity churn (which would otherwise re-run the effect and re-fetch on
    // every render) while still satisfying the exhaustive-deps lint.
    const didFetch = useRef(false);

    useEffect(() => {
        if (didFetch.current) return;
        didFetch.current = true;
        let cancelled = false;
        authenticatedApi
            .getData<ChannelsResponse>('/users/me/channels')
            .then((res) => { if (!cancelled) setData(res); })
            .catch(() => { if (!cancelled) setError(true); });
        return () => { cancelled = true; };
    }, [authenticatedApi]);

    if (error) {
        // Non-fatal: the rest of settings still works. Stay quiet rather than
        // throwing a scary banner over a read-only overview.
        return null;
    }

    if (!data) {
        return (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading channels…
            </div>
        );
    }

    // Outbound is deliberately NOT rendered (2026-07-21): distribution is a
    // per-prompt share button, not a configured channel, and no non-telephony
    // outbound channel needs setup yet. The full inbound/outbound model stays the
    // documented target — see specs/channels.md § Settings IA.
    return (
        <div className="space-y-6">
            <ChannelSection
                title="Inbound channels"
                description="Where replies can reach your inbox."
                channels={data.inbound}
            />
        </div>
    );
}
