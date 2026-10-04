// Default import, not `{ twiml }`: twilio is CommonJS, and Node's ESM loader
// (the `tsx` dev server) cannot see its named exports. esbuild could, which is
// how the Worker build hid this.
import twilio from 'twilio';
import type { twiml } from 'twilio';
import type { IvrAction, IvrResponse } from '../types';

type TwimlTarget = twiml.VoiceResponse | ReturnType<twiml.VoiceResponse['gather']>;

function applyAction(target: TwimlTarget, action: IvrAction): void {
    switch (action.type) {
        case 'say':
            target.say(action.text);
            break;
        case 'play':
            target.play(action.url);
            break;
        case 'hangup':
            (target as twiml.VoiceResponse).hangup();
            break;
        case 'record':
            // No `transcribe` — see the note on the `record` action in
            // `lib/types.ts`. Omitted rather than sent as `false`: Twilio's
            // default is off, and an explicit false invites someone to flip it.
            //
            // `maxLength` IS sent, unlike `transcribe`: Twilio's default here
            // is 3600 seconds, so silence means a one-hour voicemail rather
            // than no limit at all. See `maxLengthSeconds` in `lib/types.ts`.
            (target as twiml.VoiceResponse).record({
                action: action.actionUrl,
                maxLength: action.maxLengthSeconds,
            });
            break;
        case 'gather': {
            // Only pass what the action actually specifies: TwiML treats
            // `numDigits` and `finishOnKey` as alternative terminators, and
            // sending an undefined `numDigits` would serialize as an attribute
            // Twilio then complains about.
            const gather = (target as twiml.VoiceResponse).gather({
                action: action.actionUrl,
                method: 'POST',
                ...(action.numDigits !== undefined ? { numDigits: action.numDigits } : {}),
                ...(action.finishOnKey !== undefined ? { finishOnKey: action.finishOnKey } : {}),
                // Omitted means Twilio's 5s default, which is long enough to
                // read as a dead line between the greeting and the beep.
                ...(action.timeout !== undefined ? { timeout: action.timeout } : {}),
            });
            for (const child of action.actions) {
                applyAction(gather, child);
            }
            break;
        }
    }
}

export function ivrResponseToTwiml(actions: IvrResponse): string {
    const response = new twilio.twiml.VoiceResponse();
    for (const action of actions) {
        applyAction(response, action);
    }
    return response.toString();
}
