"use client";

import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import type { ProfileView } from 'shared/types/views';
import { useAuthedQuery } from './use-authed-query';

/**
 * The viewer's paid tier, for rendering an upsell **before** a gated flow
 * instead of after it.
 *
 * ## This is copy, not a gate
 *
 * Step 1 of `docs/feature-gates.md` — "a client-side check is copy, not a
 * gate" — applies in full. The enforcement lives on the routes that spend
 * (`requireCreatorPro()` in apps/telephony and apps/vox-pop-api). Nothing here
 * protects anything; if this hook returned `creator_pro` for everyone, the
 * server would still refuse. Its only job is to stop a free user filling in a
 * five-step wizard whose last step is a 403 (step 6 of the same doc).
 *
 * ## Why it reads `GET /users/me` rather than taking a prop
 *
 * `tier` is Self-only on `ProfileViewSelfSchema` — a viewer never learns
 * another user's plan — so the viewer's own profile is the only place it comes
 * from, and it is the same source the server gates on. Threading it down as a
 * prop from a server component would work too, but every gated surface would
 * then need its own plumbing, and the ones reachable from client-only routes
 * couldn't do it at all.
 *
 * The `['badge-counts']` query already polls this exact endpoint. This uses a
 * separate key rather than sharing it because the two want different freshness:
 * badge counts poll every 60s, whereas a tier changes about once in an account's
 * lifetime and re-fetching it on an interval is pure waste.
 *
 * ## Fails to `free`
 *
 * While loading, on error, and when signed out. That is the safe direction for
 * *copy*: showing an upsell to someone who has already paid is a visible,
 * reportable annoyance, whereas hiding it from someone who hasn't is a silent
 * dead end ending in a 403. `isLoading` is returned so a caller can render a
 * skeleton instead of a wrong answer where the flash would be jarring.
 */
export const useViewerTier = () => {
    const authenticatedApi = useAuthenticatedApi();

    const { data, isPending, isAuthHydrating, isAuthReady } = useAuthedQuery<
        ProfileView,
        Error,
        'free' | 'creator_pro'
    >({
        queryKey: ['viewer-tier'],
        queryFn: () => authenticatedApi.getData<ProfileView>('/users/me'),
        // `ProfileViewSelfSchema.tier` carries `.default('free')`, so a parsed
        // profile always has one. The `??` covers an unparsed/legacy shape
        // reaching here, normalising the same way the server does.
        select: (profile) => profile.tier ?? 'free',
        // A tier changes when someone buys or cancels — not on a timer.
        refetchOnWindowFocus: true,
        retry: 1,
    });

    return {
        tier: data ?? ('free' as const),
        isCreatorPro: data === 'creator_pro',
        isLoading: isAuthHydrating || (isAuthReady && isPending),
    };
};
