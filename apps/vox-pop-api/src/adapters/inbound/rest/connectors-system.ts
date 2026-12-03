import { Hono } from 'hono';
import { z } from 'zod';
import { ConnectorTypeSchema } from 'shared/types/records';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { connectorConfigService } from '../../../lib/ports/bindings.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { NotFoundError } from 'shared/errors';
import { ConnectorStatus } from '../../../lib/openapi-components.js';

/**
 * Connector status-report endpoint (ingestion plane) mounted at
 * `/api/v1/system/connectors`.
 *
 *   GET  /{connectorType}/config?ownerId=...  — read an owner's config.
 *   PUT  /{connectorType}/routing             — write the connector-owned
 *                                               routing settings for an owner.
 *   POST /{connectorType}/status              — report status for an owner.
 *
 * **System-auth, NOT user-auth.** `status` is connector-reported and
 * deliberately excluded from the user-facing config write shapes (a user must
 * not be able to fake e.g. a 'verified' state — Plan B / #608 review). The
 * connector itself reports it here as a trusted service, supplying the owner's
 * uid explicitly (it has no user bearer at report time). Parallels the
 * `call-forwarding/by-*` system lookups. See `specs/connector-ingestion-contract.md`.
 *
 * `PUT /routing` extends that same argument from `status` to the part of
 * `settings` that decides where a phone call goes — `phoneNumber`,
 * `voxpopNumber`, `tier`, `twilioNumberSid` (`SYSTEM_OWNED_SETTINGS`). Those
 * were user-writable through `PUT /api/v1/connectors/telephony/config` because
 * `settings` is an opaque blob the control plane does not interpret, which
 * meant a signed-in user could write another user's forwarded number into their
 * own config and take delivery of that user's inbound calls. The user-facing
 * routes now 403 on those keys and this is where they are set instead.
 *
 * Off the documented public contract by design (plain `Hono`, system-auth).
 */

const ReportStatusSchema = z.object({
    ownerId: z.string().trim().min(1),
    status: ConnectorStatus.partial(),
    // A connector may activate itself on a successful verification (e.g.
    // telephony's SIP verify-callback). Optional; omitted leaves `enabled` as-is.
    enabled: z.boolean().optional(),
});

/**
 * Routing settings for one owner.
 *
 * `settings` is a free-form record here, as it is everywhere in the control
 * plane: this route's job is *who may write* the connector-owned keys, not
 * which keys telephony has. Telephony validates its own shape, and the service
 * re-validates the whole envelope.
 */
const WriteRoutingSchema = z.object({
    ownerId: z.string().trim().min(1),
    settings: z.record(z.string(), z.unknown()),
});

const app = new Hono();

// No IP-keyed rateLimit on telephony server-to-server routes: all calls share
// apps/telephony's Worker egress IP, and telephony rate-limits per caller/viewer
// at its own edge.
app.get('/:connectorType/config', requireSystemAuth({ callers: ['telephony'] }), async (c) => {
    const typeParse = ConnectorTypeSchema.safeParse(c.req.param('connectorType'));
    if (!typeParse.success) {
        return c.json(errorEnvelope(c, 'Unknown connector type'), 400);
    }
    const ownerId = c.req.query('ownerId')?.trim();
    if (!ownerId) {
        return c.json(errorEnvelope(c, 'Missing ownerId query param'), 400);
    }

    const config = await connectorConfigService.getConfig(ownerId, typeParse.data);
    if (!config) {
        return c.json(errorEnvelope(c, 'No config for this connector/owner'), 404);
    }
    return c.json({ success: true, data: config });
});

app.put('/:connectorType/routing', requireSystemAuth({ callers: ['telephony'] }), async (c) => {
    const typeParse = ConnectorTypeSchema.safeParse(c.req.param('connectorType'));
    if (!typeParse.success) {
        return c.json(errorEnvelope(c, 'Unknown connector type'), 400);
    }

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = WriteRoutingSchema.safeParse(body);
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
    }

    // Upsert — this is the write that establishes a telephony config, because
    // the connector has to do its Twilio lookup and provisioning first and then
    // persist once. See `writeRoutingSettings` for why a phone-number change
    // resets verification.
    const saved = await connectorConfigService.writeRoutingSettings(
        parsed.data.ownerId,
        typeParse.data,
        parsed.data.settings,
    );
    return c.json({ success: true, data: saved });
});

app.post('/:connectorType/status', requireSystemAuth({ callers: ['telephony'] }), async (c) => {
    const typeParse = ConnectorTypeSchema.safeParse(c.req.param('connectorType'));
    if (!typeParse.success) {
        return c.json(errorEnvelope(c, 'Unknown connector type'), 400);
    }

    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = ReportStatusSchema.safeParse(body);
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
    }

    try {
        const updated = await connectorConfigService.reportStatus(
            parsed.data.ownerId,
            typeParse.data,
            parsed.data.status,
            { enabled: parsed.data.enabled },
        );
        return c.json({ success: true, data: updated });
    } catch (err) {
        if (err instanceof NotFoundError) {
            return c.json(errorEnvelope(c, 'No config for this connector/owner'), 404);
        }
        throw err;
    }
});

export { app as connectorsSystemRoute };
