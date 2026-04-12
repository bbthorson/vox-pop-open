import { userService } from '@/services/users';
import { promptService } from '@/services/prompts';
import { replyService } from '@/services/replies';
import { sendCallerInviteSms } from './sms';
import { findUserByForwardedPhone, findUserByDedicatedNumber } from './forwarding';
import logger from '@/lib/logger';
import type { IvrResponse, IncomingCallContext, DigitInputContext, RecordingCompleteContext } from './types';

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

export class IvrService {
    /**
     * Resolve user from incoming call context.
     * Priority: SIP URI → dedicated number (paid) → ForwardedFrom (free) → null.
     */
    async resolveUserFromCall(ctx: IncomingCallContext): Promise<{ id: string } | null> {
        // 1. SIP URI routing (existing path)
        if (ctx.toAddress.startsWith('sip:')) {
            const handle = extractHandleFromSipUri(ctx.toAddress);
            return userService.getUserData(handle);
        }

        // 2. Dedicated number routing (paid tier)
        if (ctx.calledNumber) {
            const uid = await findUserByDedicatedNumber(ctx.calledNumber);
            if (uid) return userService.getUserDataByUid(uid);
        }

        // 3. ForwardedFrom routing (free tier)
        if (ctx.forwardedFrom) {
            const uid = await findUserByForwardedPhone(ctx.forwardedFrom);
            if (uid) return userService.getUserDataByUid(uid);
        }

        // 4. Fallback: try the toAddress as a handle (backward compat)
        return userService.getUserData(ctx.toAddress);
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
            promptService.getPromptData(inboxId),
            promptService.getPromptsForUser(profile.id, 3, undefined, true),
        ]);

        if (!inboxPrompt) {
            return [
                { type: 'say', text: 'The user has not set up a voicemail.' },
                { type: 'hangup' },
            ];
        }

        // Build the gather actions (what plays while waiting for input)
        const gatherActions: IvrResponse = [];

        // VoxPop system greeting
        gatherActions.push({ type: 'say', text: VOXPOP_GREETING });

        // Play the user's greeting
        if (inboxPrompt.record.audioUrl) {
            gatherActions.push({ type: 'play', url: inboxPrompt.record.audioUrl });
        } else {
            gatherActions.push({ type: 'say', text: 'Please leave a message.' });
        }

        // Prompt menu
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
            // Gather with menu — if caller presses a digit, routes to handle-input
            {
                type: 'gather',
                numDigits: 1,
                actionUrl: `/api/webhooks/sip/handle-input?userId=${profile.id}`,
                actions: gatherActions,
            },
            // Fallback: no input → record to inbox
            {
                type: 'record',
                actionUrl: `/api/webhooks/sip/record?promptId=${inboxPrompt.record.id}&authorId=${profile.id}`,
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
        const livePrompts = await promptService.getPromptsForUser(ctx.userId, 3, undefined, true);

        if (index >= 0 && index < livePrompts.length) {
            const selectedPrompt = livePrompts[index];
            return [
                { type: 'say', text: `Recording answer for: ${selectedPrompt.record.title}. Beep.` },
                {
                    type: 'record',
                    actionUrl: `/api/webhooks/sip/record?promptId=${selectedPrompt.record.id}&authorId=${ctx.userId}`,
                    transcribe: true,
                },
            ];
        }

        // Invalid digit — fall back to inbox
        const inboxId = `inbox_${ctx.userId}`;
        return [
            { type: 'say', text: 'Invalid selection. Please leave a message.' },
            {
                type: 'record',
                actionUrl: `/api/webhooks/sip/record?promptId=${inboxId}&authorId=${ctx.userId}`,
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
            const callerProfile = await userService.getUserData(handle);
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
            const recipientProfile = await userService.getUserDataByUid(promptAuthorId);
            recipientName = recipientProfile?.displayName || recipientProfile?.handle || undefined;
        }

        try {
            await replyService.createReplyTransaction(callerUid, {
                promptId: ctx.promptId,
                audioUrl: ctx.recordingUrl,
            });
        } catch (error) {
            logger.error('[IVR] Failed to save reply:', error);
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
