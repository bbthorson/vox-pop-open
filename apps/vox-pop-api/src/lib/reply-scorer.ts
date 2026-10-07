import { z } from 'zod';
import { logger } from './logger.js';
import { workersAi } from './workers-ai.js';

/**
 * Scores a reply transcript: sentiment, energy, engagement.
 *
 * **Text-in, decisions-out.** This is the second of the two chained enrichment
 * pipelines (tech-debt #8, archived to
 * `docs/archive/tech-debt-resolved-2026H1.md`): Antiphony turns audio into a
 * transcript, and this turns that transcript into the AI cluster the dashboard
 * renders. It never touches audio bytes, which is why it lives in the BFF.
 *
 * ## Why Clef, and why only three fields
 *
 * Scoring runs on Cloudflare's Clef, a *decision* model: it takes a state (the
 * transcript) and a set of typed questions, and returns a probability for every
 * option we defined. It never writes text.
 *
 * That is the whole reason for the switch. The generative scorers before it
 * (Gemini, then Gemma 4 on Workers AI) had to be prompted for JSON and parsed
 * back, and a reply whose answer didn't parse failed as retryable — so it sat at
 * `pending` and was re-tried every sweep without ever being scored. Clef has no
 * free text to parse: the answers come back keyed by our question ids, and a
 * `choice` answer can only be one of the options we listed. It also means the
 * transcript — a stranger's words — cannot talk the model into writing anything.
 *
 * The price is that Clef cannot write either, so **summary and tags are not
 * produced any more.** `aiSummary` and `aiLabels` stay in the enrichment record
 * (older replies still carry them) but nothing writes new ones. Bringing them
 * back means adding a generative step beside this one, not replacing it.
 */

/**
 * The Clef variant. `clef-flash` (9B) is the hot-path model and is plenty for
 * classifying a voicemail; `clef` (27B) trades latency for precision. Override
 * with `CLEF_MODEL` without a code change.
 */
const CLEF_MODELS = ['clef-flash', 'clef'] as const;
type ClefModel = (typeof CLEF_MODELS)[number];
const DEFAULT_CLEF_MODEL: ClefModel = 'clef-flash';

/**
 * Cap on the transcript we send. Clef truncates long state itself, but a
 * runaway transcript is still a cost and latency problem — scoring the first
 * ~40k characters of a reply gives the same sentiment as scoring all of it.
 */
const MAX_TRANSCRIPT_INPUT = 40_000;

/**
 * The questions. The `choice` option keys are exactly the enum values in
 * `ReplyAppEnrichmentRecordSchema` (`packages/shared`), so a valid answer maps
 * straight onto the record with no translation table.
 *
 * Engagement is a 10-level rubric, lowest first. Clef returns a
 * probability-weighted level *index* (0..9), which `toReplyScore` maps onto the
 * record's documented 1–10 range.
 */
const QUESTIONS = {
    sentiment: {
        type: 'choice',
        instructions:
            'This is the transcript of a voice reply a listener left for a podcast creator. What is the overall sentiment of the reply toward the creator or their show?',
        criteria: {
            Positive: 'Warm, appreciative, enthusiastic or supportive',
            Negative: 'Critical, frustrated, hostile or disappointed',
            Neutral: 'Factual, mixed, or no clear feeling either way',
        },
    },
    energyLevel: {
        type: 'choice',
        instructions: 'How energetic is the speaker in this voice reply?',
        criteria: {
            High: 'Animated, excited or emphatic',
            Low: 'Flat, quiet, tired or subdued',
            Neutral: 'Conversational and even',
        },
    },
    engagement: {
        type: 'score',
        instructions:
            "How worth the creator's attention is this voice reply? Reward substance, a real question, a personal story or a usable idea; penalise spam, silence and empty filler.",
        criteria: [
            '1: spam, silence, or nothing usable',
            '2: a few words with no content',
            '3: a passing reaction',
            '4: a brief but genuine reaction',
            '5: a clear opinion or simple question',
            '6: an opinion with some reasoning or detail',
            '7: a thoughtful question or a personal story',
            '8: a substantive contribution the creator could use',
            '9: a standout reply worth featuring',
            '10: exceptional; the creator should hear this first',
        ],
    },
} as const;

const ChoiceAnswerSchema = z.object({ choice: z.string() });
const ScoreAnswerSchema = z.object({ score: z.number().finite() });

/**
 * Clef's output, as the `AI` binding returns it: `{ model, answers, usage }`.
 * Only `answers` is read. Each answer is parsed on its own — an answer that is
 * missing or malformed costs that field, not the whole enrichment.
 */
const ClefOutputSchema = z.object({
    answers: z.object({
        sentiment: z.unknown(),
        energyLevel: z.unknown(),
        engagement: z.unknown(),
    }),
});

export interface ReplyScore {
    sentiment?: 'Positive' | 'Negative' | 'Neutral';
    energyLevel?: 'High' | 'Low' | 'Neutral';
    /** 1–10. */
    engagementScore?: number;
}

/**
 * The scoring seam. A port rather than a direct call so the enrichment core can
 * be tested without a network or a binding — the pull/branch/write logic is the
 * part with the interesting failure modes, not the model call.
 */
export interface ReplyScorer {
    score(transcript: string): Promise<ReplyScore>;
}

function pickChoice<T extends string>(answer: unknown, allowed: readonly T[]): T | undefined {
    const parsed = ChoiceAnswerSchema.safeParse(answer);
    if (!parsed.success) return undefined;
    return allowed.find((option) => option === parsed.data.choice);
}

/** Level index 0..9 → the record's 1–10. */
function toEngagementScore(answer: unknown): number | undefined {
    const parsed = ScoreAnswerSchema.safeParse(answer);
    if (!parsed.success) return undefined;
    return Math.min(10, Math.max(1, Math.round(parsed.data.score) + 1));
}

function clefModel(): ClefModel {
    const requested = process.env.CLEF_MODEL?.trim();
    if (!requested) return DEFAULT_CLEF_MODEL;
    const match = CLEF_MODELS.find((m) => m === requested);
    if (match) return match;
    logger.warn({ requested }, '[reply-scorer] unknown CLEF_MODEL; using the default');
    return DEFAULT_CLEF_MODEL;
}

/**
 * Scores through the Worker's own `AI` binding, so the call never leaves
 * Cloudflare and needs no API key: the binding is the credential.
 */
export const clefReplyScorer: ReplyScorer = {
    async score(transcript: string): Promise<ReplyScore> {
        const ai = workersAi();
        // Never let an unbound deployment reach `aiStatus: 'complete'`.
        if (!ai) throw new Error('Workers AI binding (AI) is not bound');

        const model = clefModel();
        const raw = await ai.run(`@cf/cloudflare/${model}`, {
            // Clef also wants the variant named in the body, not just the path.
            model,
            state: transcript.slice(0, MAX_TRANSCRIPT_INPUT),
            questions: QUESTIONS,
        });

        const out = ClefOutputSchema.safeParse(raw);
        if (!out.success) {
            logger.error({ issues: out.error.issues }, '[reply-scorer] unexpected Clef output shape');
            throw new Error('No answers from Clef');
        }

        const { answers } = out.data;
        const score: ReplyScore = {
            sentiment: pickChoice(answers.sentiment, ['Positive', 'Negative', 'Neutral'] as const),
            energyLevel: pickChoice(answers.energyLevel, ['High', 'Low', 'Neutral'] as const),
            engagementScore: toEngagementScore(answers.engagement),
        };

        // All three unusable means the call did not really answer. Treat it as a
        // retryable failure rather than writing an empty `complete` record.
        if (score.sentiment === undefined && score.energyLevel === undefined && score.engagementScore === undefined) {
            logger.error({ answers }, '[reply-scorer] Clef returned no usable answers');
            throw new Error('No usable answers from Clef');
        }
        return score;
    },
};

/**
 * The scorer this deployment uses, or undefined when the `AI` binding is not
 * bound (the Node dev entry, a misconfigured Worker) — the caller then skips and
 * leaves the reply `pending` for a deployment that can score it.
 */
export function activeReplyScorer(): ReplyScorer | undefined {
    return workersAi() ? clefReplyScorer : undefined;
}

/** True when the deployment is configured to score at all. */
export function scoringConfigured(): boolean {
    return activeReplyScorer() !== undefined;
}
