import type { Defer } from './after-response.js';

/**
 * Provider-agnostic IVR instruction types.
 *
 * Business logic produces IvrAction[], adapters serialize them
 * to provider-specific formats (TwiML, FreeSWITCH XML, etc).
 */

export type IvrAction =
    | { type: 'say'; text: string }
    | { type: 'play'; url: string }
    /**
     * Collect keypad input. Either bound the input by length (`numDigits`) or
     * let the caller terminate it themselves (`finishOnKey`, conventionally
     * `#`). Extensions are variable-length, so the voicemail menu uses the
     * latter — a fixed `numDigits` could not accept both "1" and "101".
     */
    | {
          type: 'gather';
          actionUrl: string;
          actions: IvrAction[];
          numDigits?: number;
          finishOnKey?: string;
          /** Seconds to wait for input. Omitted, Twilio applies its 5s default. */
          timeout?: number;
      }
    /*
     * No `transcribe`. It was a required boolean, always sent as `true`, and
     * nothing consumed the result — Twilio billed per transcribed minute and
     * posted the text to a `transcribeCallback` that does not exist. It is also
     * upstream's job: Antiphony runs transcription as a service and the BFF
     * reads `embed.transcript` (CLAUDE.md § What belongs to Antiphony vs. to
     * us). Removed from the type, not defaulted to false, so nothing can put it
     * back by omission.
     */
    | {
          type: 'record';
          actionUrl: string;
          /**
           * Hard stop for the voicemail, in **seconds** (the unit TwiML's
           * `maxLength` wants).
           *
           * Required, not optional. Omitting the attribute is what this field
           * exists to stop being possible: Twilio's default is 3600 seconds, so
           * a `<Record>` with no `maxLength` accepted a one-hour voicemail —
           * billed by the minute, transcribed by the minute upstream, and then
           * handed to a creator to listen to. The number comes from
           * `REPLY_MAX_DURATION_SECONDS` in `@vox-pop/shared/types/audio-limits`,
           * the same cap the browser and embed recorders enforce.
           */
          maxLengthSeconds: number;
      }
    | { type: 'hangup' };

export type IvrResponse = IvrAction[];

export type CallerTrustLevel = 'verified' | 'attested' | 'unverified';

/**
 * Map Twilio's STIR/SHAKEN `StirVerstat` header to our three trust tiers
 * (`specs/future/atproto-first-replies.md` § 3.2–3.3).
 */
export function trustLevelFromStirVerstat(stirVerstat?: string): CallerTrustLevel {
    if (!stirVerstat) return 'unverified';
    if (stirVerstat === 'TN-Validation-Passed-A') return 'verified';
    if (stirVerstat === 'TN-Validation-Passed-B' || stirVerstat === 'TN-Validation-Passed-C') {
        return 'attested';
    }
    return 'unverified';
}

/** Parsed incoming call context, extracted from provider-specific request params */
export interface IncomingCallContext {
    toAddress: string;          // raw SIP URI or phone number
    forwardedFrom?: string;     // ForwardedFrom header — originating phone for free tier routing
    calledNumber?: string;      // Called — the Twilio number that received the call (paid tier routing)
    callerPhoneNumber?: string; // From — caller's phone number (E.164)
    /** Twilio's STIR/SHAKEN attestation string (`StirVerstat`). */
    stirVerstat?: string;
    /**
     * Registers best-effort work that must outlive the response (the rendition
     * cache warm). Optional so tests and callers without a runtime context can
     * omit it; see `lib/after-response.ts`.
     */
    defer?: Defer;
}

export interface DigitInputContext {
    /** The RECIPIENT's uid — resolved on the incoming call and carried on the callback URL. */
    userId: string;
    /** The extension the caller keyed in (variable length, `#`-terminated). */
    digits: string;
    /** STIR/SHAKEN attestation carried from the incoming call. */
    stirVerstat?: string;
    /**
     * Registers best-effort work that must outlive the response (the rendition
     * cache warm). Optional so tests and callers without a runtime context can
     * omit it; see `lib/after-response.ts`.
     */
    defer?: Defer;
}

export interface RecordingCompleteContext {
    /**
     * The **Antiphony post id** of the prompt this voicemail answers — the
     * parent the reply post hangs off. (Pre-F7 this was a legacy `prompts/` doc
     * id, often the `inbox_<uid>` convention; both are gone.)
     */
    promptPostId: string;
    /** The prompt's author — the person receiving the voicemail. For the SMS invite. */
    promptOwnerUid?: string;
    /** Twilio's extension-less RecordingUrl. */
    recordingUrl: string;
    /**
     * Twilio's RecordingSid. Used as the idempotency key on the upload + reply
     * write, so a webhook Twilio retries can't duplicate the voicemail.
     */
    recordingSid?: string;
    callerAddress: string;  // raw SIP URI or phone number
    callerPhoneNumber?: string; // E.164 phone number if available (for SMS invite)
    /** Twilio's STIR/SHAKEN attestation string (`StirVerstat`). */
    stirVerstat?: string;
    /**
     * Registers best-effort work that must outlive the response (the caller
     * invite SMS). See `lib/after-response.ts`.
     */
    defer?: Defer;
}
