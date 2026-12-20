import { findUserByForwardedPhone, findUserByDedicatedNumber } from './forwarding.js';
import { logger } from './logger.js';
import { apiRequest, ApiClientError, withQuery } from './api-client.js';
import { fetchTwilioRecording, RECORDING_MIME_TYPE } from './twilio-recording.js';
import { sendTransactionalSms } from './twilio-sms.js';
import { isTwilioPlayable } from './playable-audio.js';
import { buildRenditionUrl } from './config.js';
import type { Defer } from './after-response.js';
import { ANONYMOUS_REPLIER_UID } from 'shared/types/records';
import { REPLY_MAX_DURATION_SECONDS } from 'shared/types/audio-limits';
import {
    trustLevelFromStirVerstat,
    type IvrAction,
    type IvrResponse,
    type IncomingCallContext,
    type DigitInputContext,
    type RecordingCompleteContext,
} from './types.js';

/**
 * IVR business logic for the telephony service.
 *
 * Resolves the inbound caller to a user, asks the Vox Pop BFF which of that
 * user's prompts a caller can reach, drives the conversation, and then —  the
 * point of the whole thing — **turns the voicemail into a reply post on the
 * prompt it was left against.**
 *
 * ## The write path (Stream 4 F7 C)
 *
 * A voicemail becomes an Antiphony reply in four hops, all against the BFF:
 *
 *   1. `POST /system/users/by-phone` — the caller's number becomes a Vox Pop
 *      uid. Not a synthetic id: it's the *same* uid the BFF resolves for that
 *      number when the person verifies it by phone OTP on the web, so a voicemail and a later on-domain reply
 *      from the same person are one identity, in one People row.
 *   2. `fetchTwilioRecording` — we pull the bytes ourselves, because we're the
 *      service that holds Twilio's credentials (see that module).
 *   3. `POST /system/audio/upload` — the bytes go to Antiphony, which content-
 *      addresses them and hands back an atproto blob ref.
 *   4. `POST /system/replies` — the reply post, carrying that blob as its audio
 *      embed, hung off the prompt's post id.
 *
 * Keyed by Twilio's `RecordingSid` as an idempotency key throughout, so a
 * webhook Twilio retries can't produce a second copy of someone's message.
 *
 * Everything the IVR reads now comes from the BFF too — `core-api` is gone.
 * Prompts are Antiphony posts, so a prompt is addressed by **post id**, and the
 * old `inbox_<uid>` convention is dead: which prompt an un-targeted voicemail
 * lands on is now the owner's *configured* choice, served by
 * `GET /system/voicemail/routing`.
 */

const VOXPOP_GREETING =
    'This voicemail is managed by Vox Pop. ' +
    "If you know the extension of the prompt you'd like to respond to, enter it now followed by pound. " +
    'Otherwise, please stay on the line.';

/**
 * The greeting when the owner has no extension prompts.
 *
 * The wording above promises a menu and then asks the caller to wait for it —
 * both wrong with nothing to dial, and "please stay on the line" is precisely
 * the dead pause it used to describe. Recording starts immediately in that case,
 * so the greeting says nothing about keypads or waiting.
 */
const VOXPOP_GREETING_NO_EXTENSIONS = 'This voicemail is managed by Vox Pop.';

/**
 * How long `<Gather>` waits for an extension once the greeting has finished.
 *
 * Twilio's default is 5 seconds and is applied whenever the attribute is
 * omitted, which is where the reported "long pause before the beep" came from.
 * The window only has to cover a caller reacting to a menu they have just heard
 * — they have been listening to the options for the whole greeting — so 3s is
 * ample, and the cost of it being slightly short is that they get the record
 * beep instead, which is where most callers were going anyway.
 */
const EXTENSION_GATHER_TIMEOUT_SECONDS = 3;

/**
 * Probe budget for the mp3 rendition, distinct from the 2s default in
 * `playable-audio.ts`.
 *
 * The default is right for the *original* audio, a GCS object that answers
 * immediately. It is wrong for the rendition, which is transcoded on demand and
 * therefore has a real miss cost.
 *
 * The 5s came from a measurement against `apps/audio-rendition`, the Cloud Run
 * transcoder this repo used to own: it ran with no `minScale`, so it scaled to
 * zero and a call arriving cold paid the container start. Measured 2026-08-16 on
 * the first real Worker call — the cold start took **1.856s** server-side and
 * the 2s budget aborted ~150ms later, so the caller heard the prompt title
 * spoken instead of the owner's actual audio. At low call volume the service was
 * cold for *most* calls, making the degraded path the common one.
 *
 * ⚠️ That service is now deleted and renditions come from Antiphony, so the
 * cold-start number no longer describes the thing being probed. **The budget is
 * kept at 5s anyway, deliberately**: Antiphony transcodes on demand too (its own
 * `RENDER_TIMEOUT_MS` is 8s), so a miss still costs seconds, and 5s remains the
 * right order of magnitude. It is now an unmeasured budget against a new
 * backend — worth re-measuring, not worth guessing downward.
 *
 * The worst case is this plus the 2s original-audio probe plus the routing
 * fetch — comfortably inside Twilio's ~15s webhook budget. Raising the shared
 * default instead would have doubled the wrong probe's ceiling too.
 *
 * This whole path disappears when renditions are produced at ingest by
 * Antiphony (migration spec § 9) — at which point there is no request-time
 * transcode to wait on.
 */
const RENDITION_PROBE_TIMEOUT_MS = 5000;

/**
 * Fallback author for a caller who withholds their number — see `resolveCallerUid`.
 * The shared sentinel (no `users/` doc); the BFF People projection renders it as
 * an "Anonymous" row.
 */
const ANONYMOUS_CALLER_UID = ANONYMOUS_REPLIER_UID;

/** Extract handle from a SIP URI like "sip:handle@domain" or "sips:handle@domain" */
function extractHandleFromSipUri(address: string): string {
    if (address.startsWith('sip:') || address.startsWith('sips:')) {
        const match = address.match(/^sips?:([^@]+)@/);
        return match ? match[1] : address.replace(/^sips?:/, '');
    }
    return address;
}

interface UserProfileLite {
    id: string;
    handle?: string;
    displayName?: string;
}

/** One prompt a caller can reach, as `GET /system/voicemail/routing` returns it. */
interface VoicemailTarget {
    postId: string;
    title: string;
    audioUrl?: string;
    orgName?: string;
}

interface VoicemailRouting {
    default: VoicemailTarget | null;
    options: (VoicemailTarget & { extension: string })[];
}

interface Envelope<T> {
    success: boolean;
    data: T;
}

/** Public handle lookup — SIP ingress addresses users by handle. */
async function fetchUserByHandle(handle: string): Promise<UserProfileLite | null> {
    try {
        const res = await apiRequest<Envelope<UserProfileLite>>(
            `/api/v1/users/${encodeURIComponent(handle)}`,
            { auth: { mode: 'none' } },
        );
        return res.data;
    } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) return null;
        throw err;
    }
}

/**
 * Profile-by-uid. System-auth: the public `/users/:handle` route resolves
 * handles only, and deliberately so — an anonymous uid→profile lookup would be
 * a profile-enumeration primitive.
 */
async function fetchUserByUid(uid: string): Promise<UserProfileLite | null> {
    try {
        const res = await apiRequest<Envelope<UserProfileLite>>(
            `/api/v1/system/users/${encodeURIComponent(uid)}`,
            { auth: { mode: 'system' } },
        );
        return res.data;
    } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) return null;
        throw err;
    }
}

/** The recipient's whole voicemail menu — default target + extensions — in one call. */
async function fetchVoicemailRouting(uid: string): Promise<VoicemailRouting> {
    try {
        const res = await apiRequest<Envelope<VoicemailRouting>>(
            withQuery('/api/v1/system/voicemail/routing', { uid }),
            { auth: { mode: 'system' } },
        );
        return res.data;
    } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
            return { default: null, options: [] };
        }
        throw err;
    }
}

/**
 * The caller's Vox Pop identity.
 *
 * A caller with a number gets the uid behind that number — the same one the web
 * OTP gate would mint, which is what makes the voicemail a reply from a *person*
 * rather than from nobody.
 *
 * A caller who withholds caller ID has no identity to resolve, and we fall back
 * to the shared `guest_sip` author. That's a genuinely lossy bucket (every
 * withheld-ID caller collapses into one "person"), but it is strictly better
 * than dropping the message: the owner still gets the audio, still hears it, and
 * the reply still hangs off the right prompt.
 */
async function resolveCallerUid(
    callerPhoneNumber: string | undefined,
    stirVerstat?: string,
): Promise<{ uid: string; phoneVerified: boolean }> {
    if (!callerPhoneNumber) return { uid: ANONYMOUS_CALLER_UID, phoneVerified: true };

    const trustLevel = trustLevelFromStirVerstat(stirVerstat);
    try {
        const res = await apiRequest<
            Envelope<{ uid: string; isNewUser?: boolean; phoneVerified?: boolean }>
        >('/api/v1/system/users/by-phone', {
            method: 'POST',
            auth: { mode: 'system' },
            body: { phoneNumber: callerPhoneNumber, trustLevel },
        });
        return {
            uid: res.data.uid,
            phoneVerified: res.data.phoneVerified ?? trustLevel === 'verified',
        };
    } catch (err) {
        // Never fail the call over identity. An un-attributed voicemail the owner
        // can still listen to beats a dropped one.
        logger.error({ err }, '[IVR] caller identity resolution failed; falling back to anonymous');
        return { uid: ANONYMOUS_CALLER_UID, phoneVerified: true };
    }
}

/** Best-effort post-call confirmation SMS for unverified callers (`specs/future/atproto-first-replies.md` § 3.4). */
async function sendCallerVerificationSms(ctx: RecordingCompleteContext, unverifiedUid: string): Promise<void> {
    if (!ctx.callerPhoneNumber) return;
    try {
        let creatorHandle: string | undefined;
        if (ctx.promptOwnerUid) {
            const owner = await fetchUserByUid(ctx.promptOwnerUid).catch(() => null);
            const maybeHandle = (owner as { handle?: string } | null)?.handle;
            if (typeof maybeHandle === 'string' && maybeHandle.trim()) {
                creatorHandle = maybeHandle;
            }
        }
        const started = await apiRequest<Envelope<{ optedOut: boolean; token?: string }>>(
            '/api/v1/system/caller-verification/start',
            {
                method: 'POST',
                auth: { mode: 'system' },
                body: {
                    phoneNumber: ctx.callerPhoneNumber,
                    unverifiedUid,
                    promptPostId: ctx.promptPostId,
                    ...(creatorHandle ? { creatorHandle } : {}),
                },
            },
        );
        if (started.data.optedOut || !started.data.token) return;

        const label = creatorHandle ? `@${creatorHandle}` : 'a creator';
        const link = `https://voxpop.audio/c/${started.data.token}`;
        await sendTransactionalSms(
            ctx.callerPhoneNumber,
            `You left a message for ${label} on Vox Pop. Reply YES to confirm it was you, or tap: ${link} Reply STOP to opt out.`,
        );
    } catch (err) {
        logger.warn({ err, promptPostId: ctx.promptPostId }, '[IVR] caller verification SMS failed');
    }
}

export class IvrService {
    /**
     * Resolve the RECIPIENT from an incoming call.
     * Priority: SIP URI → dedicated number (paid) → ForwardedFrom (free) → null.
     */
    async resolveUserFromCall(ctx: IncomingCallContext): Promise<{ id: string } | null> {
        // 1. SIP URI routing
        if (ctx.toAddress.startsWith('sip:') || ctx.toAddress.startsWith('sips:')) {
            const handle = extractHandleFromSipUri(ctx.toAddress);
            return fetchUserByHandle(handle);
        }

        // 2. Dedicated number routing (paid tier)
        if (ctx.calledNumber) {
            const uid = await findUserByDedicatedNumber(ctx.calledNumber);
            if (uid) return fetchUserByUid(uid);
        }

        // 3. ForwardedFrom routing (free tier)
        if (ctx.forwardedFrom) {
            const uid = await findUserByForwardedPhone(ctx.forwardedFrom);
            if (uid) return fetchUserByUid(uid);
        }

        // 4. Fallback: try the toAddress as a handle (backward compat)
        return fetchUserByHandle(ctx.toAddress);
    }

    /**
     * Step 1: Incoming call — greeting, the owner's default prompt, and the
     * extension menu. Falls through to recording against the default prompt if
     * the caller dials nothing.
     */
    async handleIncomingCall(ctx: IncomingCallContext): Promise<IvrResponse> {
        const profile = await this.resolveUserFromCall(ctx);
        if (!profile) {
            return [
                { type: 'say', text: 'The number you have reached is not available.' },
                { type: 'hangup' },
            ];
        }

        const routing = await fetchVoicemailRouting(profile.id);

        // No default target = the user has no prompts at all, so there is nothing
        // for a voicemail to be a reply TO. (Pre-F7 this was the "has not set up
        // a voicemail" case — the missing `inbox_<uid>` prompt.)
        if (!routing.default) {
            return [
                { type: 'say', text: 'The user has not set up a voicemail.' },
                { type: 'hangup' },
            ];
        }

        // The extension menu only exists when there is something to dial. Both
        // the greeting wording and the `<Gather>` wrapper below hang off this.
        const hasExtensions = routing.options.length > 0;

        const greetingActions: IvrResponse = [
            { type: 'say', text: hasExtensions ? VOXPOP_GREETING : VOXPOP_GREETING_NO_EXTENSIONS },
        ];

        // The default prompt's own audio IS the greeting the caller answers. Off
        // the BFF this is an Antiphony signed URL; Twilio fetches it anonymously
        // and its TTL comfortably outlives a call.
        //
        // But only if Twilio can decode it. Browser-recorded prompts are
        // webm/opus, which `<Play>` renders as static rather than refusing —
        // see `playable-audio.ts`.
        //
        // Three-way: play the original when it's already playable (voicemail
        // audio arrives from Twilio as mp3, so this is the common case); else
        // hand Twilio the mp3 rendition; else speak the title. Speaking the
        // title is a poor substitute for hearing the owner ask the question,
        // but it is a substitute — a minute of noise is not.
        const audioAction = routing.default.audioUrl
            ? await this.resolvePromptAudio(routing.default.audioUrl, ctx.defer)
            : null;

        if (audioAction) {
            greetingActions.push(audioAction);
        } else {
            if (routing.default.audioUrl) {
                greetingActions.push({ type: 'say', text: routing.default.title });
            }
            greetingActions.push({ type: 'say', text: 'Please leave a message.' });
        }

        if (hasExtensions) {
            greetingActions.push({
                type: 'say',
                text: 'Or, use your keypad to answer one of my other questions.',
            });
            for (const option of routing.options) {
                greetingActions.push({
                    type: 'say',
                    text: `For ${option.title}, dial extension ${spellDigits(option.extension)}.`,
                });
            }
        }

        if (routing.default.orgName) {
            greetingActions.push({
                type: 'say',
                text: `Your reply goes to ${routing.default.orgName}'s team.`,
            });
        }

        // With no extensions there is nothing to collect, and `<Gather>` would
        // still sit through its timeout before falling through to `<Record>` —
        // a dead pause between the greeting and the beep, on every single call.
        // It is not merely useless here but harmful: any key the caller does
        // press routes to `handleDigitInput`, which has no option to match and
        // answers "That extension was not recognized."
        //
        // So emit the greeting bare and go straight to recording.
        if (!hasExtensions) {
            return [...greetingActions, recordAction(routing.default.postId, profile.id, ctx.stirVerstat)];
        }

        const handleInputQs = new URLSearchParams({ userId: profile.id });
        if (ctx.stirVerstat) handleInputQs.set('stirVerstat', ctx.stirVerstat);
        return [
            {
                type: 'gather',
                finishOnKey: '#',
                // Explicit rather than inherited. Twilio's default is 5s, which
                // is the whole pause; this is the caller's window to key an
                // extension AFTER the greeting has finished playing, so it only
                // needs to cover reaction time.
                timeout: EXTENSION_GATHER_TIMEOUT_SECONDS,
                actionUrl: `/webhooks/sip/handle-input?${handleInputQs.toString()}`,
                actions: greetingActions,
            },
            recordAction(routing.default.postId, profile.id, ctx.stirVerstat),
        ];
    }

    /**
     * The `<Play>` action for a prompt's audio, or null when nothing playable
     * can be produced and the caller should hear the title spoken instead.
     *
     * Prefers the original: it's one fewer hop, and audio that already arrived
     * as mp3 needs no rendition. Falls back to the transcoding function only
     * for formats Twilio can't decode, and probes that with HEAD — the function
     * is ours (unlike the GCS signed URL, which is signed per-method), so a HEAD
     * gets the content type without pulling the whole body back.
     *
     * The probe earns its keep either way. Antiphony's audio route 404s a
     * rendition that does not exist yet and transcodes on demand, so the first
     * fetch for a prompt may legitimately miss — the HEAD is what turns that
     * into "speak the title this once and warm the cache" rather than dead air
     * on a live call. Nothing about this method changed at the cutover; only the
     * URL `buildRenditionUrl` returns did.
     */
    private async resolvePromptAudio(audioUrl: string, defer?: Defer): Promise<IvrAction | null> {
        if (await isTwilioPlayable(audioUrl)) {
            return { type: 'play', url: audioUrl };
        }

        const renditionUrl = buildRenditionUrl(audioUrl);
        if (!renditionUrl) {
            // Either the flag is off, or this is a legacy source Antiphony will
            // not serve. There is no second provider since `apps/audio-rendition`
            // was deleted, so the caller hears the title spoken.
            logger.warn('[IVR] prompt audio is unplayable and no rendition is available for it');
            return null;
        }

        // A cache HIT answers in milliseconds and we play it. A MISS has to
        // download, run ffmpeg, and upload — seconds, against a Twilio webhook
        // budget of ~15s with a caller listening to silence. So probe briefly,
        // and on a miss warm the cache in the background and speak the title
        // this once. The first call after a prompt changes is degraded; every
        // call after it plays the real audio.
        if (await isTwilioPlayable(renditionUrl, { method: 'HEAD', timeoutMs: RENDITION_PROBE_TIMEOUT_MS })) {
            return { type: 'play', url: renditionUrl };
        }

        // Through `defer`, not a bare `void`: a floating fetch is cut off when
        // the TwiML response returns, so the cache never warmed and every call
        // stayed degraded rather than just the first.
        const warm = fetch(renditionUrl, { method: 'HEAD' }).catch(() => {});
        defer?.(warm);
        logger.warn('[IVR] rendition not ready; warming cache and speaking title this call');
        return null;
    }

    /**
     * Step 2: Caller entered an extension — record against that prompt.
     */
    async handleDigitInput(ctx: DigitInputContext): Promise<IvrResponse> {
        if (!ctx.userId || !ctx.digits) {
            return [
                { type: 'say', text: 'Invalid request.' },
                { type: 'hangup' },
            ];
        }

        const routing = await fetchVoicemailRouting(ctx.userId);
        const selected = routing.options.find((o) => o.extension === ctx.digits);

        if (selected) {
            const audioAction = selected.audioUrl
                ? await this.resolvePromptAudio(selected.audioUrl, ctx.defer)
                : null;

            const actions: IvrAction[] = audioAction
                ? [audioAction]
                : [
                      ...(selected.title ? [{ type: 'say' as const, text: selected.title }] : []),
                      { type: 'say', text: 'Please leave a message.' },
                  ];
            if (selected.orgName) {
                actions.push({
                    type: 'say',
                    text: `Your reply goes to ${selected.orgName}'s team.`,
                });
            }
            actions.push(recordAction(selected.postId, ctx.userId, ctx.stirVerstat));
            return actions;
        }

        // Unknown extension — don't punish the caller, just fall back to the
        // default prompt, which is where they'd have landed by staying silent.
        if (!routing.default) {
            return [
                { type: 'say', text: 'The user has not set up a voicemail.' },
                { type: 'hangup' },
            ];
        }

        const fallbackActions: IvrAction[] = [
            { type: 'say', text: 'That extension was not recognized. Please leave a message.' },
        ];
        if (routing.default.orgName) {
            fallbackActions.push({
                type: 'say',
                text: `Your reply goes to ${routing.default.orgName}'s team.`,
            });
        }
        fallbackActions.push(recordAction(routing.default.postId, ctx.userId, ctx.stirVerstat));
        return fallbackActions;
    }

    /**
     * Step 3: Recording complete — write the voicemail as a reply post on the
     * prompt, say goodbye.
     */
    async handleRecordingComplete(ctx: RecordingCompleteContext): Promise<IvrResponse> {
        if (!ctx.promptPostId || !ctx.recordingUrl) {
            return [
                { type: 'say', text: 'Error saving recording.' },
                { type: 'hangup' },
            ];
        }

        const { uid: callerUid, phoneVerified } = await resolveCallerUid(
            ctx.callerPhoneNumber,
            ctx.stirVerstat,
        );

        try {
            await this.writeVoicemailReply(ctx, callerUid);
        } catch (err) {
            logger.error({ err, promptPostId: ctx.promptPostId }, '[IVR] Failed to save voicemail reply');
            return [
                { type: 'say', text: 'An error occurred while saving your message.' },
                { type: 'hangup' },
            ];
        }

        // One transactional confirmation text after an unverified call
        // (`specs/future/atproto-first-replies.md` § 3.4). Deferred so it never
        // delays or fails the call's TwiML response.
        if (!phoneVerified && ctx.callerPhoneNumber && callerUid !== ANONYMOUS_CALLER_UID) {
            if (ctx.defer) {
                ctx.defer(sendCallerVerificationSms(ctx, callerUid));
            } else {
                void sendCallerVerificationSms(ctx, callerUid);
            }
        }

        return [
            {
                type: 'say',
                text: 'Thank you. Your message has been delivered. This voicemail is powered by Vox Pop.',
            },
            { type: 'hangup' },
        ];
    }

    /**
     * Bytes → Antiphony blob → reply post. Split out of the handler so the
     * TwiML branch above reads as the call flow it is, not as plumbing.
     *
     * `RecordingSid` is the idempotency key on BOTH hops: Twilio retries webhooks
     * it believes failed, and the same recording must converge on the same reply
     * rather than duplicating it. (It also dedupes the blob for free — Antiphony
     * content-addresses, so identical bytes are the same object regardless.)
     */
    private async writeVoicemailReply(ctx: RecordingCompleteContext, callerUid: string): Promise<void> {
        const audio = await fetchTwilioRecording(ctx.recordingUrl);

        const formData = new FormData();
        formData.append('file', audio, `voicemail.mp3`);
        formData.append('authorUid', callerUid);
        // Stores the recording in the prompt's private reply space, where the
        // reply below is written. Without it the audio would be public.
        formData.append('parentPostId', ctx.promptPostId);

        const upload = await apiRequest<Envelope<{ blob: unknown }>>('/api/v1/system/audio/upload', {
            method: 'POST',
            auth: { mode: 'system' },
            formData,
            idempotencyKey: ctx.recordingSid,
        });

        await apiRequest('/api/v1/system/replies', {
            method: 'POST',
            auth: { mode: 'system' },
            idempotencyKey: ctx.recordingSid,
            body: {
                authorUid: callerUid,
                parentPostId: ctx.promptPostId,
                embed: {
                    $type: 'dev.antiphony.embed.audio',
                    audio: upload.data.blob,
                },
            },
        });

        logger.info(
            { promptPostId: ctx.promptPostId, callerUid, mimeType: RECORDING_MIME_TYPE },
            '[IVR] voicemail written as a reply post',
        );
    }
}

/**
 * The record step, pointed at one prompt. `promptPostId` is an **Antiphony post
 * id** — it rides the callback URL and comes back to us on the recording webhook
 * as the parent the reply hangs off.
 */
function recordAction(promptPostId: string, ownerUid: string, stirVerstat?: string): IvrResponse[number] {
    const qs = new URLSearchParams({ promptPostId, ownerUid });
    if (stirVerstat) qs.set('stirVerstat', stirVerstat);
    return {
        type: 'record',
        actionUrl: `/webhooks/sip/record?${qs.toString()}`,
        // The phone line is one of four doors onto the same reply, and a
        // responder does not know which one they came through — so it enforces
        // the same ceiling the browser and embed recorders do. Twilio truncates
        // at the limit and still posts the recording, which is the behaviour we
        // want: the caller keeps what they said.
        maxLengthSeconds: REPLY_MAX_DURATION_SECONDS,
    };
}

/*
 * `transcribe: true` used to be on that record verb, and nothing read the
 * result.
 *
 * Twilio bills per transcribed minute and posts the text to a `transcribeCallback`
 * that does not exist here, so every voicemail paid for a transcript that went
 * nowhere. It is also the wrong side of the boundary: transcription is a service
 * **Antiphony** provides (its `transcribe` stage, on an ElevenLabs adapter), and
 * the BFF opts a post in and reads `embed.transcript` — see CLAUDE.md § What
 * belongs to Antiphony vs. to us. Asking Twilio for a second transcript we throw
 * away is a recurring charge for a duplicate of something upstream already does
 * better.
 */

/**
 * "101" → "1 0 1". Twilio's TTS reads a bare number as a quantity ("one hundred
 * and one"), which is not what the caller has to type.
 */
function spellDigits(extension: string): string {
    return extension.split('').join(' ');
}

export const ivrService = new IvrService();
