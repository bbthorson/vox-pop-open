import { OpenAPIHono } from '@hono/zod-openapi';
import {
    CHANNEL_DESCRIPTORS,
    type ChannelDescriptor,
    type ChannelState,
    type ChannelView,
} from 'shared/types/channels';
import { type ConnectorConfigRecord } from 'shared/types/records';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import {
    connectorConfigService,
    loadUserProfile,
} from '../../../lib/ports/bindings.js';
import { logger } from '../../../lib/logger.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { ChannelsResponse } from '../../../lib/openapi-components.js';

/**
 * Channels read-model — `GET /api/v1/users/me/channels` (Phase 1 of
 * `specs/channels.md`).
 *
 * Projects the scattered per-user channel state into one uniform inbound /
 * outbound list, with no storage migration. Sources, by channel:
 *   - phone               → `telephony` connector envelope (call forwarding).
 *                           SIP is not an ingress: no account has a provisioned
 *                           endpoint (nothing writes `user_sip`), so it no
 *                           longer makes the channel read as active
 *                           (2026-10-28; `telephony.sip` is planned)
 *   - phone-voicemail     → outbound face of the same telephony substrate (the
 *                           IVR greeting); reachable when forwarding is active
 *   - bluesky-publishing  → linked Bluesky DID on the profile
 *   - web-capture/embed   → always-on (static)
 *   - *-coming-soon       → registered-but-unbuilt (static)
 *
 * Read-only. The control-plane writes (enable/disable/configure) stay on their
 * existing per-channel endpoints until Phase 2 consolidation.
 */

// The per-user inputs the projection needs, gathered once up front.
interface ChannelContext {
    telephony: ConnectorConfigRecord | null;
    hasBlueskyIdentity: boolean;
}

/**
 * Resolve a descriptor + per-user context into the dynamic half of a row
 * (`state` / `enabled` / `statusDetail`). The static half is copied from the
 * descriptor by the caller.
 */
function resolveState(
    d: ChannelDescriptor,
    ctx: ChannelContext,
): Pick<ChannelView, 'state' | 'enabled' | 'statusDetail'> {
    if (d.comingSoon) {
        return { state: 'coming-soon', enabled: false, statusDetail: null };
    }
    if (d.alwaysOn) {
        return { state: 'active', enabled: true, statusDetail: null };
    }

    switch (d.type) {
        case 'phone': {
            // Inbound voice, through call forwarding — the telephony connector.
            const cfg = ctx.telephony;
            if (!cfg) return { state: 'unconfigured', enabled: false, statusDetail: null };
            // ConnectorStatus.state is a subset of ChannelState — passthrough.
            return {
                state: (cfg.status?.state ?? 'unconfigured') as ChannelState,
                enabled: cfg.enabled,
                statusDetail: cfg.status?.detail ?? null,
            };
        }
        case 'phone-voicemail': {
            // Outbound face of telephony: the IVR plays the user's voicemail
            // prompt to callers (apps/telephony IvrService). Reachable whenever
            // forwarding is active, since that is the only way a call arrives.
            return ctx.telephony?.status?.state === 'active'
                ? { state: 'active', enabled: true, statusDetail: 'Plays your voicemail prompt to callers' }
                : { state: 'unconfigured', enabled: false, statusDetail: null };
        }
        case 'bluesky-publishing':
            // Publishing is usable once an identity is linked. The dependency
            // is surfaced via the descriptor's `dependsOn` hint when unmet.
            return ctx.hasBlueskyIdentity
                ? { state: 'active', enabled: true, statusDetail: null }
                : { state: 'unconfigured', enabled: false, statusDetail: null };
        default:
            // Configurable channel with no resolver yet — render as unconfigured
            // rather than throw, so adding a descriptor can't 500 the endpoint.
            return { state: 'unconfigured', enabled: false, statusDetail: null };
    }
}

function toView(d: ChannelDescriptor, ctx: ChannelContext): ChannelView {
    return {
        type: d.type,
        direction: d.direction,
        label: d.label,
        description: d.description,
        alwaysOn: d.alwaysOn,
        configurable: d.configurable,
        gated: d.gated,
        dependsOn: d.dependsOn,
        ...resolveState(d, ctx),
    };
}

/** Read the telephony connector config; null (→ "unconfigured") on any failure. */
async function readTelephony(uid: string): Promise<ConnectorConfigRecord | null> {
    try {
        return await connectorConfigService.getConfig(uid, 'telephony');
    } catch (err) {
        // Degrade this one channel rather than 500-ing the whole aggregate.
        logger.warn({ err, uid }, '[users/me/channels] telephony connector read failed');
        return null;
    }
}

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const getChannelsRoute = createAppRoute({
    method: 'get',
    path: '/',
    tags: ['Users', 'Channels'],
    operationId: 'listChannels',
    summary: 'List the viewer\'s inbound & outbound channels',
    description:
        'Uniform read-model over the viewer\'s channel state — the connector ' +
        'envelopes, linked Bluesky identity, and always-on web/embed ' +
        'surfaces — grouped by direction. Read-only (Phase 1 of specs/channels.md).',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    responses: {
        200: jsonResponse(ChannelsResponse, 'The viewer\'s channels, grouped by direction'),
        401: errorResponse('Not authenticated'),
        404: errorResponse('Profile not found'),
    },
});

app.openapi(getChannelsRoute, async (c) => {
    const uid = c.get('viewerUid')!;

    const [profile, telephony] = await Promise.all([
        // Owner viewing their own channels; `loadUserProfile` reads users/{uid}
        // → ProfileView (the exact projection core-api's userService.getUserDataByUid
        // returned — both are `getProfileByUid`). Only `bluesky?.did` + existence
        // are used here. The full /users surface lands on the BFF later (Stance A).
        loadUserProfile(uid),
        readTelephony(uid),
    ]);

    if (!profile) {
        return c.json(errorEnvelope(c, 'Profile not found'), 404);
    }

    const ctx: ChannelContext = {
        telephony,
        hasBlueskyIdentity: Boolean(profile.bluesky?.did),
    };

    const inbound: ChannelView[] = [];
    const outbound: ChannelView[] = [];
    for (const d of CHANNEL_DESCRIPTORS) {
        (d.direction === 'outbound' ? outbound : inbound).push(toView(d, ctx));
    }

    return c.json({ success: true as const, data: { inbound, outbound } }, 200);
});

export { app as usersChannelsRoute };
