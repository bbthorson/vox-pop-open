import { twiml } from 'twilio';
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
            (target as twiml.VoiceResponse).record({
                action: action.actionUrl,
                transcribe: action.transcribe,
            });
            break;
        case 'gather': {
            const gather = (target as twiml.VoiceResponse).gather({
                numDigits: action.numDigits,
                action: action.actionUrl,
                method: 'POST',
            });
            for (const child of action.actions) {
                applyAction(gather, child);
            }
            break;
        }
    }
}

export function ivrResponseToTwiml(actions: IvrResponse): string {
    const response = new twiml.VoiceResponse();
    for (const action of actions) {
        applyAction(response, action);
    }
    return response.toString();
}
