import { describe, it, expect } from 'vitest';
import { ConnectorConfigService, type ConnectorConfigInput } from './connector-config';
import type { ConnectorConfigDependencies } from '../ports/connector-config-dependencies';
import type { ConnectorConfigRecord, ConnectorType } from 'shared/types/records';
import { ForbiddenError, NotFoundError } from 'shared/errors';

/**
 * Unit tests for ConnectorConfigService — the logic the route tests mock out:
 * envelope stamping on create, settings deep-merge + updatedAt on update, the
 * NotFoundError path, enable/disable, status read, and — crucially — that
 * `status` is connector-owned (set only via reportStatus, never by saveConfig /
 * updateConfig) and preserved across user-facing config writes.
 */

const NOW = new Date('2026-06-17T12:00:00.000Z');
const LATER = new Date('2026-06-18T12:00:00.000Z');

function key(ownerId: string, type: ConnectorType) {
    return `${ownerId}:${type}`;
}

function fakeDeps(initial: ConnectorConfigRecord[] = [], clock = () => NOW) {
    const store = new Map<string, ConnectorConfigRecord>(
        initial.map((r) => [key(r.ownerId, r.connectorType), r]),
    );
    const deps: ConnectorConfigDependencies = {
        async getConfig(ownerId, type) {
            return store.get(key(ownerId, type)) ?? null;
        },
        async saveConfig(record) {
            store.set(key(record.ownerId, record.connectorType), record);
        },
        async updateConfig(ownerId, type, updates) {
            const existing = store.get(key(ownerId, type));
            if (existing) store.set(key(ownerId, type), { ...existing, ...updates });
        },
        async deleteConfig(ownerId, type) {
            store.delete(key(ownerId, type));
        },
        now() {
            return clock();
        },
    };
    return { deps, store };
}

const input: ConnectorConfigInput = {
    settings: { phoneNumber: '+15551234567', tier: 'free' },
    secretRef: null,
    enabled: false,
};

/**
 * Arrange a config the way production does — as the connector.
 *
 * `input` carries `phoneNumber` and `tier`, which are `SYSTEM_OWNED_SETTINGS`
 * for telephony: a *user* write naming them is a 403, which is the boundary
 * this suite tests separately. Every case below that merely needs a config to
 * exist goes through this, so the arrangement says which actor it is.
 */
function seedConfig(svc: ConnectorConfigService, ownerId = 'u-1') {
    return svc.saveConfig(ownerId, 'telephony', input, 'system');
}

describe('ConnectorConfigService.saveConfig', () => {
    it('stamps the envelope and defaults status to unconfigured on first create', async () => {
        const { deps, store } = fakeDeps();
        const svc = new ConnectorConfigService(deps);

        const saved = await seedConfig(svc);

        expect(saved.connectorType).toBe('telephony');
        expect(saved.ownerId).toBe('u-1');
        expect(saved.createdAt).toEqual(NOW);
        expect(saved.updatedAt).toEqual(NOW);
        expect(saved.status).toEqual({ state: 'unconfigured' });
        expect(saved.settings).toEqual({ phoneNumber: '+15551234567', tier: 'free' });
        expect(store.get('u-1:telephony')).toEqual(saved);
    });

    it('keeps settings opaque (arbitrary keys preserved)', async () => {
        const { deps } = fakeDeps();
        const svc = new ConnectorConfigService(deps);

        const saved = await svc.saveConfig('u-1', 'telephony', {
            ...input,
            settings: { anything: { nested: true }, count: 3 },
        }, 'system');
        expect(saved.settings).toEqual({ anything: { nested: true }, count: 3 });
    });

    it('preserves connector-owned status and original createdAt on replace', async () => {
        // Seed + advance the connector to an 'active' status.
        const { deps } = fakeDeps();
        const svc = new ConnectorConfigService(deps);
        await seedConfig(svc);
        await svc.reportStatus('u-1', 'telephony', { state: 'active' });

        // A later user-facing PUT must not reset status or createdAt. It sends
        // no routing settings — those are the connector's — and the ones
        // already stored survive the replace.
        const replaced = await svc.saveConfig('u-1', 'telephony', {
            settings: {},
            secretRef: null,
            enabled: true,
        });
        expect(replaced.status.state).toBe('active');
        expect(replaced.settings.phoneNumber).toBe('+15551234567');
        expect(replaced.createdAt).toEqual(NOW);
        expect(replaced.enabled).toBe(true);
    });
});

describe('ConnectorConfigService.updateConfig', () => {
    it('shallow-merges settings (does not drop unrelated keys)', async () => {
        const seed = await seedConfig(new ConnectorConfigService(fakeDeps().deps));
        const { deps } = fakeDeps([seed], () => LATER);
        const svc = new ConnectorConfigService(deps);

        const updated = await svc.updateConfig('u-1', 'telephony', {
            settings: { carrier: 'verizon' },
        });

        expect(updated.settings).toEqual({
            phoneNumber: '+15551234567',
            tier: 'free',
            carrier: 'verizon',
        });
        expect(updated.updatedAt).toEqual(LATER);
        expect(updated.createdAt).toEqual(NOW);
    });

    it('throws NotFoundError when no config exists', async () => {
        const { deps } = fakeDeps();
        const svc = new ConnectorConfigService(deps);
        await expect(svc.updateConfig('u-x', 'telephony', { enabled: true })).rejects.toBeInstanceOf(
            NotFoundError,
        );
    });
});

describe('ConnectorConfigService.setEnabled', () => {
    it('flips enabled', async () => {
        const seed = await seedConfig(new ConnectorConfigService(fakeDeps().deps));
        const { deps } = fakeDeps([seed]);
        const svc = new ConnectorConfigService(deps);

        expect((await svc.setEnabled('u-1', 'telephony', true)).enabled).toBe(true);
        expect((await svc.setEnabled('u-1', 'telephony', false)).enabled).toBe(false);
    });

    it('throws NotFoundError when no config exists', async () => {
        const { deps } = fakeDeps();
        const svc = new ConnectorConfigService(deps);
        await expect(svc.setEnabled('u-x', 'telephony', true)).rejects.toBeInstanceOf(NotFoundError);
    });
});

describe('ConnectorConfigService.reportStatus', () => {
    it('merges status and stamps its updatedAt', async () => {
        const seed = await seedConfig(new ConnectorConfigService(fakeDeps().deps));
        const { deps } = fakeDeps([seed], () => LATER);
        const svc = new ConnectorConfigService(deps);

        const updated = await svc.reportStatus('u-1', 'telephony', { state: 'error', detail: 'verify failed' });
        expect(updated.status.state).toBe('error');
        expect(updated.status.detail).toBe('verify failed');
        expect(updated.status.updatedAt).toEqual(LATER);
    });

    it('throws NotFoundError when no config exists', async () => {
        const { deps } = fakeDeps();
        const svc = new ConnectorConfigService(deps);
        await expect(svc.reportStatus('u-x', 'telephony', { state: 'active' })).rejects.toBeInstanceOf(
            NotFoundError,
        );
    });

    it('merges status.data so reporting one field does not drop the others', async () => {
        const seed = await seedConfig(new ConnectorConfigService(fakeDeps().deps));
        const { deps } = fakeDeps([seed]);
        const svc = new ConnectorConfigService(deps);

        await svc.reportStatus('u-1', 'telephony', { data: { verificationAttempts: 2 } });
        const after = await svc.reportStatus('u-1', 'telephony', { data: { verificationStatus: 'verified' } });

        expect(after.status.data).toEqual({ verificationAttempts: 2, verificationStatus: 'verified' });
    });

    it('optionally flips enabled (connector-driven activation on verify)', async () => {
        const seed = await seedConfig(new ConnectorConfigService(fakeDeps().deps));
        const { deps } = fakeDeps([seed]);
        const svc = new ConnectorConfigService(deps);

        const updated = await svc.reportStatus('u-1', 'telephony', { state: 'active' }, { enabled: true });
        expect(updated.enabled).toBe(true);
        expect(updated.status.state).toBe('active');
    });
});

/**
 * The settings a connector owns (launch audit blocker 5).
 *
 * `settings` is an opaque blob the control plane does not interpret, and that
 * was read as "therefore nothing in it needs protecting". Telephony keeps the
 * fields that decide **where a phone call goes** in there: `phoneNumber` is
 * what `GET /call-forwarding/by-phone` resolves an inbound SIP call against,
 * so a signed-in user could PUT another user's forwarded number into their own
 * config and take delivery of that user's calls.
 */
describe('system-owned connector settings', () => {
    it('refuses a user PUT that names a routing field', async () => {
        const { deps, store } = fakeDeps();
        const svc = new ConnectorConfigService(deps);

        await expect(
            svc.saveConfig('attacker', 'telephony', {
                settings: { phoneNumber: '+15559999999' },
                secretRef: null,
                enabled: true,
            }),
        ).rejects.toBeInstanceOf(ForbiddenError);
        // Nothing partially written.
        expect(store.get('attacker:telephony')).toBeUndefined();
    });

    it('refuses a user PATCH that names a routing field', async () => {
        const seed = await seedConfig(new ConnectorConfigService(fakeDeps().deps));
        const { deps } = fakeDeps([seed]);
        const svc = new ConnectorConfigService(deps);

        await expect(
            svc.updateConfig('u-1', 'telephony', { settings: { voxpopNumber: '+15558881234' } }),
        ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('refuses a user PATCH that renames a shared number to dedicated', async () => {
        // The hijack `numberKind` allowed while it was missing from the list:
        // the dedicated lookup matches `numberKind = 'dedicated'`, and a shared
        // config's `voxpopNumber` is the number every shared user forwards to.
        const seed = await seedConfig(new ConnectorConfigService(fakeDeps().deps));
        const { deps, store } = fakeDeps([seed]);
        const svc = new ConnectorConfigService(deps);

        await expect(
            svc.updateConfig('u-1', 'telephony', { settings: { numberKind: 'dedicated' } }),
        ).rejects.toThrow(/numberKind/);
        expect(store.get('u-1:telephony')?.settings.numberKind).toBeUndefined();
    });

    it('refuses the same write as a PUT', async () => {
        const { deps } = fakeDeps();
        const svc = new ConnectorConfigService(deps);

        await expect(
            svc.saveConfig('u-1', 'telephony', {
                settings: { numberKind: 'dedicated' },
                secretRef: null,
                enabled: true,
            }),
        ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('names the offending fields, so the refusal is actionable', async () => {
        const { deps } = fakeDeps();
        const svc = new ConnectorConfigService(deps);

        await expect(
            svc.saveConfig('u-1', 'telephony', {
                settings: { phoneNumber: '+1', twilioNumberSid: 'PN1', carrier: 'verizon' },
                secretRef: null,
                enabled: false,
            }),
        ).rejects.toThrow(/phoneNumber, twilioNumberSid/);
    });

    it('still lets a user write the presentational settings', async () => {
        // The boundary is "decides routing or spend", not "connector-derived" —
        // `carrier` and `lineType` only shape the dial-code instructions.
        const seed = await seedConfig(new ConnectorConfigService(fakeDeps().deps));
        const { deps } = fakeDeps([seed]);
        const svc = new ConnectorConfigService(deps);

        const updated = await svc.updateConfig('u-1', 'telephony', {
            settings: { carrier: 'att', lineType: 'mobile' },
        });
        expect(updated.settings.carrier).toBe('att');
        expect(updated.settings.phoneNumber).toBe('+15551234567');
    });

    it('lets the connector write them', async () => {
        const { deps } = fakeDeps();
        const svc = new ConnectorConfigService(deps);

        const saved = await svc.writeRoutingSettings('u-1', 'telephony', {
            phoneNumber: '+15551234567',
            tier: 'free',
            voxpopNumber: '+15558881234',
            twilioNumberSid: null,
        });
        expect(saved.settings.phoneNumber).toBe('+15551234567');
        expect(saved.ownerId).toBe('u-1');
    });

});

/**
 * Verification is a claim about ONE number.
 *
 * `verificationStatus: 'verified'` means a call placed to that number came back
 * to us, so the carrier redirect is real — and the reverse index requires it.
 * Carrying it across a number change would start routing a number nobody has
 * proven anything about.
 */
describe('ConnectorConfigService.writeRoutingSettings', () => {
    async function seeded() {
        const { deps: d0 } = fakeDeps();
        const setup = new ConnectorConfigService(d0);
        await setup.writeRoutingSettings('u-1', 'telephony', {
            phoneNumber: '+15551234567',
            tier: 'free',
            voxpopNumber: '+15558881234',
        });
        await setup.reportStatus(
            'u-1',
            'telephony',
            { state: 'active', data: { verificationStatus: 'verified', verificationAttempts: 3 } },
            { enabled: true },
        );
        const seed = (await setup.getConfig('u-1', 'telephony'))!;
        const { deps } = fakeDeps([seed], () => LATER);
        return new ConnectorConfigService(deps);
    }

    it('resets verification and disables the connector when the number changes', async () => {
        const svc = await seeded();

        const updated = await svc.writeRoutingSettings('u-1', 'telephony', {
            phoneNumber: '+15557654321',
        });

        expect(updated.settings.phoneNumber).toBe('+15557654321');
        expect(updated.status.data?.verificationStatus).toBe('pending');
        expect(updated.status.data?.verificationAttempts).toBe(0);
        expect(updated.status.state).toBe('pending');
        // Enabled + unverified is the state `reportStatus` is careful never to
        // produce, so a number change must not create it either.
        expect(updated.enabled).toBe(false);
    });

    it('keeps verification when the number is re-written unchanged', async () => {
        // A repeated setup or a retry must not send the user round the
        // verification loop again.
        const svc = await seeded();

        const updated = await svc.writeRoutingSettings('u-1', 'telephony', {
            phoneNumber: '+15551234567',
            carrier: 'att',
        });

        expect(updated.status.data?.verificationStatus).toBe('verified');
        expect(updated.enabled).toBe(true);
        expect(updated.settings.carrier).toBe('att');
    });

    it('merges rather than replaces, so an unrelated key survives', async () => {
        const svc = await seeded();

        const updated = await svc.writeRoutingSettings('u-1', 'telephony', { tier: 'paid' });

        expect(updated.settings.tier).toBe('paid');
        expect(updated.settings.voxpopNumber).toBe('+15558881234');
    });

    it('creates the config when there is none, so setup is one write', async () => {
        const { deps } = fakeDeps();
        const svc = new ConnectorConfigService(deps);

        const created = await svc.writeRoutingSettings('u-1', 'telephony', {
            phoneNumber: '+15551234567',
        });

        expect(created.createdAt).toEqual(NOW);
        expect(created.enabled).toBe(false);
        expect(created.status.state).toBe('unconfigured');
    });
});

describe('ConnectorConfigService.getStatus / getConfig / deleteConfig', () => {
    it('getStatus returns the status sub-object, or null when absent', async () => {
        const { deps } = fakeDeps();
        const svc = new ConnectorConfigService(deps);
        await seedConfig(svc);
        await svc.reportStatus('u-1', 'telephony', { state: 'active' });

        expect((await svc.getStatus('u-1', 'telephony'))?.state).toBe('active');
        expect(await svc.getStatus('u-x', 'telephony')).toBeNull();
    });

    it('deleteConfig removes the record', async () => {
        const seed = await seedConfig(new ConnectorConfigService(fakeDeps().deps));
        const { deps } = fakeDeps([seed]);
        const svc = new ConnectorConfigService(deps);

        await svc.deleteConfig('u-1', 'telephony');
        expect(await svc.getConfig('u-1', 'telephony')).toBeNull();
    });
});
