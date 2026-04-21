/**
 * @proprietary Tier 2 — Requires GEMINI_API_KEY. Provides transcription,
 * sentiment analysis, engagement scoring, and tag generation.
 */
import {GoogleGenAI} from "@google/genai";
import * as admin from "firebase-admin";
import * as logger from "firebase-functions/logger";

/**
 * Default Gemini model used for transcription + enrichment.
 * Override with the GEMINI_MODEL env var (functions/.env or Firebase params)
 * without changing code. Flash-Lite is tuned for cheap audio transcription
 * and light classification. Preview model as of 2026-04 — bump to the GA
 * alias when Google publishes it.
 * https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite-preview
 */
const DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite-preview";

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

    try {
      return JSON.parse(text) as AIAnalysisResult;
    } catch (e) {
      logger.error("Failed to parse Gemini response as JSON", {text, error: e});
      throw new Error("Invalid response format from AI");
    }
  }
}

export const aiService = new AIService();
