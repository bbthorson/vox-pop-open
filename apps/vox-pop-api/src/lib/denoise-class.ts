import type { RegisterRemotePostRequest } from 'shared/types/remote-posts';
import { loadUserProfile, organizationService } from './ports/bindings.js';
import { logger } from './logger.js';

/**
 * Which denoiser Antiphony runs for a post: its processing class
 * (`bbthorson/antiphony` `specs/processing-classes.md`). `standard` is RNNoise,
 * `premium` is ElevenLabs Voice Isolation. Derived from the upstream request
 * type rather than redefined, so the contract stays Antiphony's.
 */
export type DenoiseClass = NonNullable<NonNullable<RegisterRemotePostRequest['processing']>['classes']>['denoise'] &
    string;

/**
 * Noise removal is free; ElevenLabs isolation is what Creator Pro pays for
 * (`audio.voice-isolation` in `docs/features.yaml`, and `docs/feature-gates.md`
 * § Two tracks: individual plans charge for cost only).
 *
 * The class follows whoever PAYS for the audio, never the person who recorded
 * it: for a prompt, its author; for a reply, the prompt's owner, because a
 * reply's author is an audience member (often a phone caller) who can never be
 * the payer.
 *
 * Any plan other than `creator_pro`, a missing profile included, is `standard`
 * — the same fail-closed reading as `checkCreatorPro`. A failed read is also
 * `standard`, logged: a database blip must not drop a voicemail, and the cheap
 * denoiser is the safe direction to be wrong in.
 */
export async function denoiseClassForUser(uid: string | undefined): Promise<DenoiseClass> {
    if (!uid) return 'standard';
    try {
        const profile = await loadUserProfile(uid);
        return profile?.tier === 'creator_pro' ? 'premium' : 'standard';
    } catch (err) {
        logger.error({ err, uid }, '[denoise-class] plan read failed; using the standard denoiser');
        return 'standard';
    }
}

/**
 * The same rule for an org's prompts, which the ORG pays for: its own plan
 * (`OrganizationRecord.tier`), not the posting member's. Every org is `free`
 * until billing exists, so today this is always `standard`.
 */
export async function denoiseClassForOrg(orgId: string): Promise<DenoiseClass> {
    try {
        const org = await organizationService.getOrganization(orgId);
        return org && org.record.tier !== 'free' ? 'premium' : 'standard';
    } catch (err) {
        logger.error({ err, orgId }, '[denoise-class] org plan read failed; using the standard denoiser');
        return 'standard';
    }
}
