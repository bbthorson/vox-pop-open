import {
    ConnectorConfigRecordSchema,
    type ConnectorConfigRecord,
    type ConnectorStatus,
    type ConnectorType,
} from 'shared/types/records';
import { ForbiddenError, NotFoundError } from 'shared/errors';
import type { ConnectorConfigDependencies } from '../ports/connector-config-dependencies';

/**
 * Input shape for create/replace — the wire fields a caller controls. The
 * service owns `connectorType` (route path), `ownerId` (auth), the
 * `createdAt`/`updatedAt` stamps, and `status` (connector-reported, set only via
 * `reportStatus` — never by an end-user write), so all are excluded here.
 */
export type ConnectorConfigInput = Omit<
    ConnectorConfigRecord,
    'connectorType' | 'ownerId' | 'status' | 'createdAt' | 'updatedAt'
>;

/**
 * Settings keys a connector owns, per connector type — never writable by the
 * user whose config it is.
 *
 * ## Why `settings` being opaque was not enough
 *
 * The control plane treats `settings` as a blob it does not interpret, which is
 * the right shape for a uniform primitive and was read as "therefore nothing in
 * it needs protecting". `status` was excluded from the user-facing write shapes
 * because a user must not fake `verified`; nobody asked the same question of
 * `settings`, where telephony keeps the fields that decide **where a phone call
 * goes and what gets spent**:
 *
 *   - `phoneNumber` — the reverse index `GET /call-forwarding/by-phone` reads.
 *     Writing someone else's forwarded number into your own config points their
 *     inbound calls at your inbox.
 *   - `voxpopNumber` — the same for `by-dedicated`, the paid-tier DID.
 *   - `twilioNumberSid` — the handle `DELETE /users/me/call-forwarding` passes
 *     to Twilio's release API. A borrowed SID releases another user's number.
 *   - `tier` — `free` vs `paid` here is shared-vs-dedicated routing, and
 *     `by-dedicated` requires `paid`.
 *
 * Every one of those is *derived by the connector*: telephony gets
 * `phoneNumber` from the user, but only after a Twilio line-type lookup, and it
 * mints the other three itself. So none of them was ever a user input, and the
 * user-facing write path had no business accepting them.
 *
 * Keyed by connector type because the answer is connector-specific — `telephony`
 * is the only member of `ConnectorTypeSchema` today, so a connector with no
 * entry keeps the fully-opaque contract and the map is what makes that the
 * default rather than an exception someone has to remember.
 *
 * `lineType` and `carrier` are deliberately NOT on this list. They are
 * connector-derived too, but they only shape the dial-code instructions the
 * user is shown — a wrong value is a user's own broken setup, not a route to
 * someone else's calls. The line here is "decides routing or spend", not
 * "derived by the connector", because a list that grows on the looser test
 * stops being read as a security boundary.
 */
export const SYSTEM_OWNED_SETTINGS: Partial<Record<ConnectorType, readonly string[]>> = {
    // `numberKind` is `tier` under its current name. Both are listed for as long
    // as the dedicated lookup matches both: the rename shipped without it, which
    // let a user PATCH `numberKind: 'dedicated'` onto a shared-number config and
    // take delivery of every call to the shared number. A key either routing
    // lookup reads belongs here — `connector-config.test.ts` pins that.
    telephony: ['phoneNumber', 'voxpopNumber', 'numberKind', 'tier', 'twilioNumberSid'],
};

/** The system-owned keys a caller tried to write, if any. */
function systemOwnedKeysIn(
    connectorType: ConnectorType,
    settings: Record<string, unknown> | undefined,
): string[] {
    if (!settings) return [];
    const owned = SYSTEM_OWNED_SETTINGS[connectorType];
    if (!owned) return [];
    return owned.filter((key) => key in settings);
}

/**
 * Who is making the write.
 *
 * `user` is the authenticated owner through `/api/v1/connectors/*`; `system` is
 * the connector itself through `/api/v1/system/connectors/*`, which is
 * system-auth and supplies the ownerId explicitly.
 *
 * Rejected rather than silently stripped. A user who PUTs a `phoneNumber` and
 * gets a 200 has been told their forwarding number is set, and would find out
 * otherwise when a call went missing; the connector, meanwhile, would be the
 * only thing that could put it right. A 403 naming the field is the answer that
 * survives being read months later.
 */
export type ConnectorWriteActor = 'user' | 'system';

/**
 * ConnectorConfigService — the uniform control plane for connector settings
 * (Plan B). Pure envelope CRUD over `ConnectorConfigRecord`; the core never
 * interprets `settings` (opaque, connector-validated) and never stores raw
 * secrets (only `secretRef`).
 *
 * Telephony is the first connector to use this (see
 * `specs/plan-b-connector-boundaries.md`); the contract is intentionally
 * connector-agnostic so future ingress/egress connectors and the web settings
 * page (the control-plane UI) drive every connector through one shape.
 */
export class ConnectorConfigService {
    constructor(private readonly deps: ConnectorConfigDependencies) {}

    /** Read an owner's config for a connector. Returns null if none exists. */
    async getConfig(ownerId: string, connectorType: ConnectorType): Promise<ConnectorConfigRecord | null> {
        return this.deps.getConfig(ownerId, connectorType);
    }

    /**
     * Create (or replace) an owner's config. Stamps `createdAt`/`updatedAt`
     * fresh and re-validates the full envelope at the service boundary.
     */
    async saveConfig(
        ownerId: string,
        connectorType: ConnectorType,
        input: ConnectorConfigInput,
        actor: ConnectorWriteActor = 'user',
    ): Promise<ConnectorConfigRecord> {
        this.assertMayWriteSettings(connectorType, input.settings, actor);
        const now = this.deps.now();
        // Read existing so a user-facing config write preserves the
        // system-owned fields: `status` (connector-reported — never set here;
        // see reportStatus) and the original `createdAt`. Default both on first
        // create.
        const existing = await this.deps.getConfig(ownerId, connectorType);
        // A user PUT is a full replace of the fields a user owns — but the
        // connector-owned settings survive it, exactly as `status` does. Without
        // this, "replace" would let a user clear their `phoneNumber` by
        // omission and strand a live carrier redirect that only the connector
        // can take down; rejecting the write outright would be worse, since
        // omitting a field you were never allowed to send is not an error.
        const preserved = this.systemOwnedFrom(connectorType, existing?.settings);
        const record: ConnectorConfigRecord = {
            ...input,
            settings: { ...input.settings, ...preserved },
            connectorType,
            ownerId,
            status: existing?.status ?? { state: 'unconfigured' },
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
        };
        const validated = ConnectorConfigRecordSchema.parse(record);
        await this.deps.saveConfig(validated);
        return validated;
    }

    /**
     * Apply a partial update. Stamps `updatedAt`. Throws `NotFoundError` if no
     * config exists (the core-api error handler maps it to 404).
     */
    async updateConfig(
        ownerId: string,
        connectorType: ConnectorType,
        updates: Partial<ConnectorConfigInput>,
        actor: ConnectorWriteActor = 'user',
    ): Promise<ConnectorConfigRecord> {
        this.assertMayWriteSettings(connectorType, updates.settings, actor);
        const existing = await this.deps.getConfig(ownerId, connectorType);
        if (!existing) {
            throw new NotFoundError(`No ${connectorType} connector config for this owner`);
        }
        const now = this.deps.now();
        // Merge `settings` rather than replace it. Firestore overwrites a
        // top-level map field wholesale on update, so a partial PATCH like
        // `{ settings: { tier: 'pro' } }` would otherwise drop every other
        // settings key (phoneNumber, …). Shallow-merge preserves the rest.
        const settings = updates.settings
            ? { ...existing.settings, ...updates.settings }
            : existing.settings;
        const merged: ConnectorConfigRecord = {
            ...existing,
            ...updates,
            settings,
            updatedAt: now,
        };
        const validated = ConnectorConfigRecordSchema.parse(merged);
        await this.deps.updateConfig(ownerId, connectorType, { ...updates, settings, updatedAt: now });
        return validated;
    }

    /**
     * Enable or disable a connector. Convenience over `updateConfig` — flips
     * the `enabled` flag. Throws `NotFoundError` if no config exists.
     */
    async setEnabled(
        ownerId: string,
        connectorType: ConnectorType,
        enabled: boolean,
    ): Promise<ConnectorConfigRecord> {
        return this.updateConfig(ownerId, connectorType, { enabled });
    }

    /**
     * Report connector status. **The only sanctioned way `status` is written** —
     * it is deliberately excluded from the user-facing config write shapes so an
     * end-user can't fake a state (e.g. 'verified'). Intended for the connector
     * itself, via a privileged (system-auth) path wired in the telephony
     * migration. Shallow-merges onto existing status and stamps its `updatedAt`.
     *
     * Optionally also flips `enabled` in the same write — the connector
     * legitimately activates a connector on a successful verification (e.g.
     * telephony's SIP verify-callback). This is connector-driven activation, not
     * a user status-fake, so it's allowed on this trusted path. Throws
     * `NotFoundError` if no config exists.
     */
    async reportStatus(
        ownerId: string,
        connectorType: ConnectorType,
        status: Partial<ConnectorStatus>,
        opts?: { enabled?: boolean },
    ): Promise<ConnectorConfigRecord> {
        const existing = await this.deps.getConfig(ownerId, connectorType);
        if (!existing) {
            throw new NotFoundError(`No ${connectorType} connector config for this owner`);
        }
        const now = this.deps.now();
        // Merge the opaque `data` sub-blob (same rationale as settings in
        // updateConfig) so reporting one status field doesn't drop the others
        // (e.g. updating verificationStatus mustn't wipe verificationAttempts).
        const data = status.data
            ? { ...existing.status.data, ...status.data }
            : existing.status.data;
        const nextStatus: ConnectorStatus = { ...existing.status, ...status, data, updatedAt: now };
        const enabled = opts?.enabled ?? existing.enabled;
        const merged: ConnectorConfigRecord = { ...existing, status: nextStatus, enabled, updatedAt: now };
        const validated = ConnectorConfigRecordSchema.parse(merged);
        await this.deps.updateConfig(ownerId, connectorType, { status: nextStatus, enabled, updatedAt: now });
        return validated;
    }

    /**
     * Read just the connector's status. Returns null if no config exists (the
     * route maps that to 404).
     */
    async getStatus(ownerId: string, connectorType: ConnectorType): Promise<ConnectorStatus | null> {
        const config = await this.deps.getConfig(ownerId, connectorType);
        return config ? config.status : null;
    }

    /**
     * Write the connector-owned routing settings — the system half of the
     * boundary `assertMayWriteSettings` enforces on the user half.
     *
     * An **upsert**, deliberately. Telephony's setup does the Twilio line-type
     * lookup and number provisioning first and then persists in one call; a
     * create-only path would leave it doing two writes with a window in which a
     * config exists with no routing on it, and an update-only path could not
     * do first-time setup at all. So this is the single write that establishes a
     * telephony config, and the user-facing routes are left owning `enabled`,
     * `secretRef` and the presentational settings.
     *
     * ## Changing the phone number resets verification
     *
     * `verificationStatus: 'verified'` is a claim about **one** number: that a
     * call placed to it came back to us, so the carrier redirect is real. Carry
     * it across a number change and the reverse index — which requires
     * `verified` — starts routing a number nobody has proven anything about.
     * `enabled` goes with it, because a connector that is on and unverified is
     * the state `reportStatus` is careful never to produce.
     *
     * The comparison is on the incoming value versus the stored one, so a
     * re-write of the same number (a repeated setup, a retry) keeps its
     * verification and does not send the user round the loop again.
     */
    async writeRoutingSettings(
        ownerId: string,
        connectorType: ConnectorType,
        settings: Record<string, unknown>,
    ): Promise<ConnectorConfigRecord> {
        const now = this.deps.now();
        const existing = await this.deps.getConfig(ownerId, connectorType);

        const phoneChanged =
            'phoneNumber' in settings &&
            existing !== null &&
            existing.settings.phoneNumber !== settings.phoneNumber;

        const mergedSettings = { ...existing?.settings, ...settings };

        const status: ConnectorStatus = phoneChanged
            ? {
                  state: 'pending',
                  data: {
                      ...((existing?.status.data ?? {}) as Record<string, unknown>),
                      verificationStatus: 'pending',
                      verificationAttempts: 0,
                      lastVerificationAt: null,
                      failureReason: null,
                  },
                  updatedAt: now,
              }
            : (existing?.status ?? { state: 'unconfigured' });

        const record: ConnectorConfigRecord = {
            ...(existing ?? { secretRef: null }),
            connectorType,
            ownerId,
            settings: mergedSettings,
            enabled: phoneChanged ? false : (existing?.enabled ?? false),
            status,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
        };
        const validated = ConnectorConfigRecordSchema.parse(record);
        await this.deps.saveConfig(validated);
        return validated;
    }

    /** Delete an owner's config for a connector. No-op if none exists. */
    async deleteConfig(ownerId: string, connectorType: ConnectorType): Promise<void> {
        await this.deps.deleteConfig(ownerId, connectorType);
    }

    /** The connector-owned settings already on the stored record. */
    private systemOwnedFrom(
        connectorType: ConnectorType,
        settings: Record<string, unknown> | undefined,
    ): Record<string, unknown> {
        const owned = SYSTEM_OWNED_SETTINGS[connectorType];
        if (!owned || !settings) return {};
        return Object.fromEntries(
            owned.filter((key) => key in settings).map((key) => [key, settings[key]]),
        );
    }

    /**
     * Refuse a user write that touches connector-owned settings.
     *
     * Enforced here rather than in the routes so that every caller is covered by
     * one check — PUT, PATCH, and anything added later. A route-level allowlist
     * was the alternative and is the shape that rots: the second route to be
     * written is the one that forgets.
     */
    private assertMayWriteSettings(
        connectorType: ConnectorType,
        settings: Record<string, unknown> | undefined,
        actor: ConnectorWriteActor,
    ): void {
        if (actor === 'system') return;
        const offending = systemOwnedKeysIn(connectorType, settings);
        if (offending.length === 0) return;
        throw new ForbiddenError(
            `These ${connectorType} settings are set by the connector, not by you: ${offending.join(', ')}`,
        );
    }
}
