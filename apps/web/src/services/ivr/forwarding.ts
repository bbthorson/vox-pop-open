import 'server-only';
import { getAdminDb } from '@/lib/firebase/admin';
import { FieldValue } from 'firebase-admin/firestore';
import { lookupLineType } from './lookup';
import { getForwardingInstructions, type ForwardingInstructions } from './carrier-codes';
import { provisionDedicatedNumber, releaseDedicatedNumber } from './twilio-numbers';
import logger from '@/lib/logger';
import type { CallForwardingConfig } from 'shared/types/records';

const COLLECTION_DOC = 'call_forwarding';

function getConfigRef(uid: string) {
    return getAdminDb().collection('users').doc(uid).collection('private_data').doc(COLLECTION_DOC);
}

/**
 * Read a user's call forwarding config from Firestore.
 */
export async function getForwardingConfig(uid: string): Promise<CallForwardingConfig | null> {
    const snap = await getConfigRef(uid).get();
    if (!snap.exists) return null;
    return snap.data() as CallForwardingConfig;
}

/**
 * Set up call forwarding for a user.
 * Performs a Twilio line type lookup, provisions a number if paid tier,
 * and writes the config to Firestore.
 */
export async function setupForwarding(
    uid: string,
    phoneNumber: string,
    tier: 'free' | 'paid',
): Promise<{ config: CallForwardingConfig; instructions: ForwardingInstructions }> {
    // Look up line type and carrier
    const lineInfo = await lookupLineType(phoneNumber);

    // Determine VoxPop number
    let voxpopNumber: string;
    let twilioNumberSid: string | null = null;

    if (tier === 'paid') {
        const provisioned = await provisionDedicatedNumber(uid);
        voxpopNumber = provisioned.phoneNumber;
        twilioNumberSid = provisioned.sid;
    } else {
        // Shared Twilio number from env
        voxpopNumber = process.env.TWILIO_PHONE_NUMBER || '';
        if (!voxpopNumber) {
            throw new Error('TWILIO_PHONE_NUMBER not configured');
        }
    }

    const now = FieldValue.serverTimestamp();
    const config = {
        phoneNumber,
        lineType: lineInfo.lineType,
        carrier: lineInfo.carrier,
        tier,
        voxpopNumber,
        twilioNumberSid,
        verificationStatus: 'pending' as const,
        verificationAttempts: 0,
        failureReason: null,
        enabled: false,
        createdAt: now,
        updatedAt: now,
    };

    await getConfigRef(uid).set(config);

    const instructions = getForwardingInstructions(lineInfo.carrier, voxpopNumber);

    // Re-read to get resolved timestamps
    const saved = await getForwardingConfig(uid);
    return { config: saved!, instructions };
}

/**
 * Remove forwarding config and release dedicated number if applicable.
 */
export async function removeForwarding(uid: string): Promise<void> {
    const config = await getForwardingConfig(uid);
    if (!config) return;

    // Release dedicated Twilio number if paid tier
    if (config.tier === 'paid' && config.twilioNumberSid) {
        try {
            await releaseDedicatedNumber(config.twilioNumberSid);
        } catch (err) {
            logger.error('[Forwarding] Failed to release Twilio number:', err);
        }
    }

    await getConfigRef(uid).delete();
}

/**
 * Update verification status on a forwarding config.
 */
export async function updateVerificationStatus(
    uid: string,
    status: 'pending' | 'verifying' | 'verified' | 'failed',
    failureReason?: string,
): Promise<void> {
    const updates: Record<string, unknown> = {
        verificationStatus: status,
        lastVerificationAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
    };

    if (status === 'verified') {
        updates.enabled = true;
        updates.failureReason = null;
    }
    if (status === 'failed' && failureReason) {
        updates.failureReason = failureReason;
    }
    if (status === 'verifying') {
        updates.verificationAttempts = FieldValue.increment(1);
    }

    await getConfigRef(uid).update(updates);
}

/**
 * Find a user by their forwarded phone number (free tier routing).
 * Uses a collection group query on private_data.
 */
export async function findUserByForwardedPhone(phoneNumber: string): Promise<string | null> {
    const db = getAdminDb();
    const snap = await db
        .collectionGroup('private_data')
        .where('phoneNumber', '==', phoneNumber)
        .where('verificationStatus', '==', 'verified')
        .where('enabled', '==', true)
        .limit(1)
        .get();

    if (snap.empty) return null;

    // The path is users/{uid}/private_data/call_forwarding
    const docPath = snap.docs[0].ref.path;
    const parts = docPath.split('/');
    return parts[1]; // uid
}

/**
 * Find a user by their dedicated VoxPop number (paid tier routing).
 */
export async function findUserByDedicatedNumber(voxpopNumber: string): Promise<string | null> {
    const db = getAdminDb();
    const snap = await db
        .collectionGroup('private_data')
        .where('voxpopNumber', '==', voxpopNumber)
        .where('tier', '==', 'paid')
        .where('verificationStatus', '==', 'verified')
        .limit(1)
        .get();

    if (snap.empty) return null;

    const docPath = snap.docs[0].ref.path;
    const parts = docPath.split('/');
    return parts[1];
}
