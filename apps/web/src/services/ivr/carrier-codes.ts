/**
 * Static US carrier forwarding codes and instructions.
 *
 * Covers the 4 major carriers (~95% of US users).
 * Unknown carriers get generic "contact your carrier" instructions.
 */

export interface CarrierInfo {
    id: string;
    name: string;
    /** Conditional forwarding: busy + no answer + unreachable */
    conditionalCodes: { label: string; code: string }[];
    /** Unconditional forwarding (all calls) */
    unconditionalCode: string;
    /** Deactivation code */
    deactivateCode: string;
    /** Notes about known issues */
    notes?: string;
}

const CARRIERS: CarrierInfo[] = [
    {
        id: 'verizon',
        name: 'Verizon',
        conditionalCodes: [
            { label: 'Busy / No Answer / Unreachable', code: '*71{number}' },
        ],
        unconditionalCode: '*72{number}',
        deactivateCode: '*73',
        notes: 'Wi-Fi Calling may block USSD codes. Disable it temporarily if the code fails.',
    },
    {
        id: 'att',
        name: 'AT&T',
        conditionalCodes: [
            { label: 'All conditional (busy, no answer, unreachable)', code: '*004*{number}#' },
        ],
        unconditionalCode: '*21*{number}#',
        deactivateCode: '##21#',
        notes: 'Wi-Fi Calling may block USSD codes. Disable it temporarily if the code fails.',
    },
    {
        id: 'tmobile',
        name: 'T-Mobile',
        conditionalCodes: [
            { label: 'No answer (ring timeout)', code: '**61*{number}#' },
            { label: 'Busy', code: '**67*{number}#' },
            { label: 'Unreachable', code: '**62*{number}#' },
        ],
        unconditionalCode: '*21*{number}#',
        deactivateCode: '#21#',
    },
    {
        id: 'uscellular',
        name: 'US Cellular',
        conditionalCodes: [
            { label: 'Busy', code: '*90{number}' },
            { label: 'No answer', code: '*92{number}' },
        ],
        unconditionalCode: '*72{number}',
        deactivateCode: '*73',
    },
];

/** Patterns to fuzzy-match Twilio Lookup carrier names to our static data */
const CARRIER_PATTERNS: [RegExp, string][] = [
    [/verizon/i, 'verizon'],
    [/at&t|at ?& ?t|cingular/i, 'att'],
    [/t-?mobile|metro ?by ?t-?mobile|metro ?pcs/i, 'tmobile'],
    [/u\.?s\.?\s*cellular/i, 'uscellular'],
];

/**
 * Match a Twilio Lookup carrier name to our known carrier data.
 * Returns null for unknown carriers.
 */
export function resolveCarrier(carrierName: string | null): CarrierInfo | null {
    if (!carrierName) return null;

    for (const [pattern, carrierId] of CARRIER_PATTERNS) {
        if (pattern.test(carrierName)) {
            return CARRIERS.find(c => c.id === carrierId) || null;
        }
    }
    return null;
}

export interface ForwardingInstructions {
    carrier: CarrierInfo | null;
    /** Formatted steps the user should follow */
    steps: string[];
    /** Whether the carrier is recognized (false = generic instructions) */
    isKnownCarrier: boolean;
}

/**
 * Generate human-readable forwarding setup instructions.
 */
export function getForwardingInstructions(
    carrierName: string | null,
    voxpopNumber: string,
): ForwardingInstructions {
    const carrier = resolveCarrier(carrierName);

    if (!carrier) {
        return {
            carrier: null,
            isKnownCarrier: false,
            steps: [
                `Contact your carrier and ask to set up conditional call forwarding to ${voxpopNumber}.`,
                'Request forwarding for: busy, no answer, and unreachable.',
                'Once enabled, come back here to verify the setup.',
            ],
        };
    }

    const steps: string[] = [];

    steps.push(`Open your Phone app and dial the codes below to forward missed calls to VoxPop.`);

    // Recommend conditional forwarding (not unconditional)
    for (const cond of carrier.conditionalCodes) {
        const code = cond.code.replace('{number}', voxpopNumber);
        steps.push(`${cond.label}: dial ${code}`);
    }

    if (carrier.notes) {
        steps.push(`Note: ${carrier.notes}`);
    }

    steps.push(`To disable forwarding later, dial ${carrier.deactivateCode}`);

    return { carrier, isKnownCarrier: true, steps };
}
