import { sendCallerInviteSms } from './sms.js';
import { findUserByForwardedPhone, findUserByDedicatedNumber } from './forwarding.js';
import { logger } from './logger.js';
import { coreApiRequest, CoreApiClientError, withQuery } from './core-api-client.js';
import type {
    IvrResponse,
    IncomingCallContext,
    DigitInputContext,
    RecordingCompleteContext,
} from './types.js';

/**
 * IVR business logic for the telephony service.
 *
 * Resolves the inbound caller to a user (via SIP URI, dedicated number,
 * or ForwardedFrom header), reads the user's prompts via core-api, and
 * drives the conversational flow (greeting → menu → record → save reply).
 *
 * All cross-service reads use the apps/core-api HTTP surface:
 *
 *   - Public reads (user profile, prompt data) hit the unauthenticated
 *     `GET /api/v1/users/*` and `GET /api/v1/prompts/*` endpoints.
 *   - Reply creation uses the system-auth `POST /api/v1/system/replies`
 *     endpoint, which lets telephony attribute the reply to a uid it
 *     resolved out-of-band without needing a user bearer.
 */

const VOXPOP_GREETING = "This voicemail is managed by Vox Pop. " +
    "If you know the extension of the prompt you'd like to respond to, enter it now followed by pound. " +
    "Otherwise, please stay on the line.";

/** Extract handle from a SIP URI like "sip:handle@domain" */
export function extractHandleFromSipUri(address: string): string {
    if (address.startsWith('sip:')) {
        const match = address.match(/^sip:([^@]+)@/);
        return match ? match[1] : address.substring(4);
    }
    return address;
}

interface UserProfileLite {
    id: string;
    handle: string;
    displayName?: string;
}

interface PromptLite {
    record: {
        id: string;
        title: string;
        audioUrl?: string;
    };
}

interface UserEnvelope {
    success: boolean;
    data: UserProfileLite;
}

interface PromptEnvelope {
    success: boolean;
    data: PromptLite;
}

interface PromptListEnvelope {
    success: boolean;
    data: PromptLite[];
}

async function fetchUser(handleOrUid: string): Promise<UserProfileLite | null> {
    try {
        const res = await coreApiRequest<UserEnvelope>(
            `/api/v1/users/${encodeURIComponent(handleOrUid)}`,
            { auth: { mode: 'none' } },
        );
        return res.data;
    } catch (err) {
        if (err instanceof CoreApiClientError && err.status === 404) return null;
        throw err;
    }
}

async function fetchPrompt(promptId: string): Promise<PromptLite | null> {
    try {
        const res = await coreApiRequest<PromptEnvelope>(
            `/api/v1/prompts/${encodeURIComponent(promptId)}`,
            { auth: { mode: 'none' } },
        );
        return res.data;
    } catch (err) {
        if (err instanceof CoreApiClientError && err.status === 404) return null;
        throw err;
    }
}

async function fetchPromptsForUser(uid: string, limit: number): Promise<PromptLite[]> {
    try {
        const res = await coreApiRequest<PromptListEnvelope>(
            withQuery(`/api/v1/users/${encodeURIComponent(uid)}/prompts`, { limit }),
            { auth: { mode: 'none' } },
        );
        return res.data;
    } catch (err) {
        if (err instanceof CoreApiClientError && err.status === 404) return [];
        throw err;
    }
}

export class IvrService {
    /**
     * Resolve user from incoming call context.
     * Priority: SIP URI → dedicated number (paid) → ForwardedFrom (free) → null.
     */
    async resolveUserFromCall(ctx: IncomingCallContext): Promise<{ id: string } | null> {
        // 1. SIP URI routing
        if (ctx.toAddress.startsWith('sip:')) {
            const handle = extractHandleFromSipUri(ctx.toAddress);
            return fetchUser(handle);
        }

        // 2. Dedicated number routing (paid tier)
        if (ctx.calledNumber) {
            const uid = await findUserByDedicatedNumber(ctx.calledNumber);
            if (uid) return fetchUser(uid);
        }

        // 3. ForwardedFrom routing (free tier)
        if (ctx.forwardedFrom) {
            const uid = await findUserByForwardedPhone(ctx.forwardedFrom);
            if (uid) return fetchUser(uid);
        }

        // 4. Fallback: try the toAddress as a handle (backward compat)
        return fetchUser(ctx.toAddress);
    }

    /**
     * Step 1: Incoming call — VoxPop greeting, resolve user, play their prompt, present menu.
     * If no gather input received, falls through to record against inbox.
     */
    async handleIncomingCall(ctx: IncomingCallContext): Promise<IvrResponse> {
        const profile = await this.resolveUserFromCall(ctx);
        if (!profile) {
            return [
                { type: 'say', text: 'The number you have reached is not available.' },
                { type: 'hangup' },
            ];
        }

        const inboxId = `inbox_${profile.id}`;
        const [inboxPrompt, livePrompts] = await Promise.all([
            fetchPrompt(inboxId),
            fetchPromptsForUser(profile.id, 3),
        ]);

        if (!inboxPrompt) {
            return [
                { type: 'say', text: 'The user has not set up a voicemail.' },
                { type: 'hangup' },
            ];
        }

        const gatherActions: IvrResponse = [];

        gatherActions.push({ type: 'say', text: VOXPOP_GREETING });

        if (inboxPrompt.record.audioUrl) {
            gatherActions.push({ type: 'play', url: inboxPrompt.record.audioUrl });
        } else {
            gatherActions.push({ type: 'say', text: 'Please leave a message.' });
        }

        if (livePrompts.length > 0) {
            gatherActions.push({
                type: 'say',
                text: 'Or, use your keypad to answer one of my active questions.',
            });
            livePrompts.forEach((p, index) => {
                gatherActions.push({
                    type: 'say',
                    text: `Press ${index + 1} to answer: ${p.record.title}`,
                });
            });
        }

        return [
            {
                type: 'gather',
                numDigits: 1,
                actionUrl: `/api/v1/webhooks/sip/handle-input?userId=${profile.id}`,
                actions: gatherActions,
            },
            {
                type: 'record',
                actionUrl: `/api/v1/webhooks/sip/record?promptId=${inboxPrompt.record.id}&authorId=${profile.id}`,
                transcribe: true,
            },
        ];
    }

    /**
     * Step 2: Caller pressed a digit — select a prompt and start recording.
     */
    async handleDigitInput(ctx: DigitInputContext): Promise<IvrResponse> {
        if (!ctx.userId || !ctx.digits) {
            return [
                { type: 'say', text: 'Invalid request.' },
                { type: 'hangup' },
            ];
        }

        const index = parseInt(ctx.digits) - 1;
        const livePrompts = await fetchPromptsForUser(ctx.userId, 3);

        if (index >= 0 && index < livePrompts.length) {
            const selectedPrompt = livePrompts[index];
            return [
                { type: 'say', text: `Recording answer for: ${selectedPrompt.record.title}. Beep.` },
                {
                    type: 'record',
                    actionUrl: `/api/v1/webhooks/sip/record?promptId=${selectedPrompt.record.id}&authorId=${ctx.userId}`,
                    transcribe: true,
                },
            ];
        }

        const inboxId = `inbox_${ctx.userId}`;
        return [
            { type: 'say', text: 'Invalid selection. Please leave a message.' },
            {
                type: 'record',
                actionUrl: `/api/v1/webhooks/sip/record?promptId=${inboxId}&authorId=${ctx.userId}`,
                transcribe: true,
            },
        ];
    }

    /**
     * Step 3: Recording complete — save the reply, send SMS invite, branded goodbye.
     */
    async handleRecordingComplete(ctx: RecordingCompleteContext): Promise<IvrResponse> {
        if (!ctx.promptId || !ctx.recordingUrl) {
            return [
                { type: 'say', text: 'Error saving recording.' },
                { type: 'hangup' },
            ];
        }

        // Resolve caller identity
        let callerUid = 'guest_sip';
        let isExistingUser = false;
        const handle = extractHandleFromSipUri(ctx.callerAddress);
        if (handle && handle !== ctx.callerAddress) {
            const callerProfile = await fetchUser(handle);
            if (callerProfile) {
                callerUid = callerProfile.id;
                isExistingUser = true;
            }
        }

        // Resolve recipient name for the SMS
        let recipientName: string | undefined;
        const promptAuthorId = ctx.promptId.startsWith('inbox_')
            ? ctx.promptId.replace('inbox_', '')
            : undefined;
        if (promptAuthorId) {
            const recipientProfile = await fetchUser(promptAuthorId);
            recipientName = recipientProfile?.displayName || recipientProfile?.handle || undefined;
        }

        try {
            await coreApiRequest('/api/v1/system/replies', {
                method: 'POST',
                auth: { mode: 'system' },
                body: {
                    authorUid: callerUid,
                    promptId: ctx.promptId,
                    audioUrl: ctx.recordingUrl,
                },
            });
        } catch (error) {
            logger.error({ err: error }, '[IVR] Failed to save reply');
            return [
                { type: 'say', text: 'An error occurred while saving your message.' },
                { type: 'hangup' },
            ];
        }

        // Send SMS invite to non-VoxPop callers (fire-and-forget)
        if (!isExistingUser && ctx.callerPhoneNumber) {
            sendCallerInviteSms(ctx.callerPhoneNumber, recipientName).catch(() => {});
        }

        return [
            { type: 'say', text: 'Thank you. Your message has been delivered. This voicemail is powered by Vox Pop.' },
            { type: 'hangup' },
        ];
    }
}

export const ivrService = new IvrService();
