/**
 * @proprietary Tier 2 — Requires GEMINI_API_KEY. Provides transcription,
 * sentiment analysis, engagement scoring, and tag generation.
 */
import {GoogleGenAI} from "@google/genai";
import * as admin from "firebase-admin";
import * as logger from "firebase-functions/logger";
import {z} from "zod";

/**
 * Default Gemini model used for transcription + enrichment.
 * Override with the GEMINI_MODEL env var (functions/.env or Firebase params)
 * without changing code. Flash-Lite is tuned for cheap audio transcription
 * and light classification. Preview model as of 2026-04 — bump to the GA
 * alias when Google publishes it.
 * https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite-preview
 */
const DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite-preview";

/**
 * Maximum character lengths for AI-generated free-text fields persisted to
 * Firestore. These cap prompt-injection payloads without truncating any
 * realistic legitimate output.
 *
 * Audit ref: M2 — Gemini output persisted without schema validation.
 */
const MAX_TRANSCRIPTION_LENGTH = 20_000;
const MAX_SUMMARY_LENGTH = 2_000;
const MAX_TAG_COUNT = 20;
const MAX_TAG_LENGTH = 64;

/** Clamp the engagement score to its documented 1–10 range. */
const clampScore = (n: number): number => Math.min(10, Math.max(1, Math.round(n)));

/**
 * Sanitizing schema for the raw JSON object Gemini emits.
 *
 * The replier's spoken words become the transcript, so a prompt-injected reply
 * can steer the structured fields (sentiment / energyLevel / engagementScore /
 * tags / summary). Rather than trust them as data — OR reject the whole
 * enrichment and lose the valuable, safe-to-render transcription — each field
 * degrades INDEPENDENTLY: out-of-range scores are clamped, unknown enum values
 * dropped, and tags / summary / transcription truncated. The schema therefore
 * never throws on weird structured values; genuine API / JSON-parse failures
 * are handled upstream and still surface as `aiStatus: "error"`.
 *
 * Enum values mirror `ReplyEnrichmentRecordSchema` in `packages/shared`:
 *   sentiment:       z.enum(['Positive', 'Negative', 'Neutral'])
 *   energyLevel:     z.enum(['High', 'Low', 'Neutral'])
 *   engagementScore: z.number().min(1).max(10)
 */
const GeminiOutputSchema = z.object({
  transcription: z.string().transform((s) => s.slice(0, MAX_TRANSCRIPTION_LENGTH)).catch(""),
  sentiment: z.enum(["Positive", "Negative", "Neutral"]).optional().catch(undefined),
  energyLevel: z.enum(["High", "Low", "Neutral"]).optional().catch(undefined),
  engagementScore: z.number().transform(clampScore).optional().catch(undefined),
  tags: z
    .array(z.string().transform((t) => t.slice(0, MAX_TAG_LENGTH)).catch(""))
    // De-duplicate (the model occasionally repeats a tag), drop empties, cap count.
    .transform((arr) => Array.from(new Set(arr.filter((t) => t.length > 0))).slice(0, MAX_TAG_COUNT))
    .catch([]),
  summary: z.string().transform((s) => s.slice(0, MAX_SUMMARY_LENGTH)).catch(""),
  // Whole-object backstop: if `parsed` isn't an object at all, stay on the
  // success path with empty fields rather than throwing.
}).catch({transcription: "", tags: [], summary: ""});

export interface AIAnalysisResult {
  transcription: string;
  sentiment?: "Positive" | "Negative" | "Neutral";
  // Matches the widened ReplyRecordSchema enum. Gemini returns "Neutral"
  // for flat-affect replies; the storage schema accepts it, so the
  // AIAnalysisResult contract must too.
  energyLevel?: "High" | "Low" | "Neutral";
  engagementScore?: number;
  tags: string[];
  summary: string;
}

/**
 * AI Service — Uses the Gemini Developer API via @google/genai.
 *
 * Requires GEMINI_API_KEY secret to be set in Cloud Functions.
 * Audio files are downloaded from Firebase Storage and sent as
 * inline base64 data to avoid GCS URI limitations.
 */
export class AIService {
  private getClient(): GoogleGenAI {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is not set");
    }
    return new GoogleGenAI({apiKey});
  }

  /**
   * Downloads audio from Firebase Storage and returns base64-encoded data.
   */
  private async downloadAudioAsBase64(
      audioUrl?: string,
      storagePath?: string,
  ): Promise<{data: string; mimeType: string}> {
    const bucket = admin.storage().bucket();
    let filePath: string;

    if (storagePath) {
      filePath = storagePath;
    } else if (audioUrl) {
      // Parse Firebase Storage URL to get the object path
      const regex = /https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\/([^?]+)/;
      const match = audioUrl.match(regex);
      if (match) {
        filePath = decodeURIComponent(match[1]);
      } else {
        throw new Error("Could not parse audio URL to storage path");
      }
    } else {
      throw new Error("No audio URL or storage path provided");
    }

    const file = bucket.file(filePath);
    const [buffer] = await file.download();
    const base64 = buffer.toString("base64");

    // Determine MIME type from extension
    const ext = filePath.split(".").pop()?.toLowerCase();
    const mimeMap: Record<string, string> = {
      mp3: "audio/mp3",
      m4a: "audio/mp4",
      wav: "audio/wav",
      webm: "audio/webm",
      ogg: "audio/ogg",
      aac: "audio/aac",
      flac: "audio/flac",
    };
    const mimeType = mimeMap[ext || ""] || "audio/mp3";

    return {data: base64, mimeType};
  }

  /**
   * Processes transcription and enrichment for a given audio file.
   *
   * M2 hardening: the parsed Gemini response is validated against
   * `GeminiOutputSchema` before being returned. This is the single
   * chokepoint for both the reply trigger and the prompts trigger —
   * neither caller can receive unvalidated AI output. On schema failure
   * an error is thrown so the trigger records `aiStatus: "error"`,
   * matching the existing error handling pattern.
   */
  async enrichAudio(
      audioUrl?: string,
      storagePath?: string,
      isReply = true,
  ): Promise<AIAnalysisResult> {
    const {data, mimeType} = await this.downloadAudioAsBase64(audioUrl, storagePath);
    const ai = this.getClient();

    const typePrompt = isReply ?
      "Analyze this audio reply for a podcast inbox." :
      "Analyze this podcast prompt audio from a creator.";

    const schemaPrompt = isReply ?
      `{
        "transcription": "The full text transcription",
        "sentiment": "Positive" | "Negative" | "Neutral",
        "energyLevel": "High" | "Low" | "Neutral",
        "engagementScore": number (1-10),
        "tags": ["tag1", "tag2"],
        "summary": "A brief summary"
      }` :
      `{
        "transcription": "The full text transcription",
        "tags": ["tag1", "tag2"],
        "summary": "A brief summary"
      }`;

    const prompt = `
      ${typePrompt}
      Transcribe it and provide the following analysis in JSON format:
      ${schemaPrompt}
    `;

    const response = await ai.models.generateContent({
      model: process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
      contents: [
        {
          role: "user",
          parts: [
            {inlineData: {mimeType, data}},
            {text: prompt},
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
      },
    });

    const text = response.text;

    if (!text) {
      throw new Error("No response from Gemini");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      logger.error("Failed to parse Gemini response as JSON", {text, error: e});
      throw new Error("Invalid response format from AI");
    }

    // Sanitize the parsed object: clamp / drop / truncate untrusted structured
    // fields (prompt-injection hardening) while preserving the transcription.
    // The schema never throws on weird values — only genuine API / JSON-parse
    // failures above do, surfacing as `aiStatus: "error"`.
    const v = GeminiOutputSchema.parse(parsed);
    return {
      transcription: v.transcription,
      sentiment: v.sentiment,
      energyLevel: v.energyLevel,
      engagementScore: v.engagementScore,
      tags: v.tags,
      summary: v.summary,
    };
  }
}

export const aiService = new AIService();
