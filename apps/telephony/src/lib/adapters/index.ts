import type { IvrResponse } from '../types';
import { ivrResponseToTwiml } from './twilio';

export type SipProvider = 'twilio' | 'plivo' | 'internal';

export function serializeIvrResponse(actions: IvrResponse, provider: SipProvider = 'twilio'): string {
    switch (provider) {
        case 'twilio':
            return ivrResponseToTwiml(actions);
        default:
            throw new Error(`Unsupported SIP provider: ${provider}`);
    }
}
