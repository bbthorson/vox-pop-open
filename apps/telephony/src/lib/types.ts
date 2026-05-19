/**
 * Provider-agnostic IVR instruction types.
 *
 * Business logic produces IvrAction[], adapters serialize them
 * to provider-specific formats (TwiML, FreeSWITCH XML, etc).
 */

export type IvrAction =
    | { type: 'say'; text: string }
    | { type: 'play'; url: string }
    | { type: 'gather'; numDigits: number; actionUrl: string; actions: IvrAction[] }
    | { type: 'record'; actionUrl: string; transcribe: boolean }
    | { type: 'hangup' };

export type IvrResponse = IvrAction[];

/** Parsed incoming call context, extracted from provider-specific request params */
export interface IncomingCallContext {
    toAddress: string;          // raw SIP URI or phone number
    forwardedFrom?: string;     // ForwardedFrom header — originating phone for free tier routing
    calledNumber?: string;      // Called — the Twilio number that received the call (paid tier routing)
    callerPhoneNumber?: string; // From — caller's phone number (E.164)
}

export interface DigitInputContext {
    userId: string;
    digits: string;
}

export interface RecordingCompleteContext {
    promptId: string;
    recordingUrl: string;
    callerAddress: string;  // raw SIP URI or phone number
    callerPhoneNumber?: string; // E.164 phone number if available (for SMS invite)
}
