/**
 * @proprietary Tier 2 — Requires ELEVENLABS_API_KEY. Gated to creator_pro tier.
 */
import {ElevenLabsClient} from "@elevenlabs/elevenlabs-js";
import * as admin from "firebase-admin";
import * as logger from "firebase-functions/logger";

/**
 * Voice Isolation Service — Uses ElevenLabs Audio Isolation API
 * to remove background noise from reply audio.
 *
 * Requires ELEVENLABS_API_KEY secret to be set in Cloud Functions.
 * Gated behind paid tiers (creator_pro+) to control costs.
 */
export class VoiceIsolationService {
  private getClient(): ElevenLabsClient {
    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) {
      throw new Error("ELEVENLABS_API_KEY is not set");
    }
    return new ElevenLabsClient({apiKey});
  }

  /**
   * Downloads audio from Firebase Storage, sends it to ElevenLabs
   * for noise removal, and uploads the cleaned version back to Storage.
   *
   * @returns The Storage path and public URL of the enhanced audio file.
   */
  async isolateVoice(
      audioUrl: string,
      storagePath?: string,
  ): Promise<{enhancedStoragePath: string; enhancedAudioUrl: string}> {
    const bucket = admin.storage().bucket();

    // Resolve storage path from audioUrl if not provided
    let originalPath: string;
    if (storagePath) {
      originalPath = storagePath;
    } else {
      const regex = /https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\/([^?]+)/;
      const match = audioUrl.match(regex);
      if (!match) {
        throw new Error("Could not parse audio URL to storage path");
      }
      originalPath = decodeURIComponent(match[1]);
    }

    // Download original audio
    const file = bucket.file(originalPath);
    const [buffer] = await file.download();
    logger.log(`[VoiceIsolation] Downloaded ${(buffer.length / 1024).toFixed(1)} KB from ${originalPath}`);

    // Send to ElevenLabs
    const client = this.getClient();
    const response = await client.audioIsolation.convert({
      audio: new Blob([new Uint8Array(buffer)], {type: "audio/webm"}),
    });

    // Read the stream into a buffer
    const reader = response.getReader();
    const chunks: Uint8Array[] = [];
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
    const enhancedBuffer = Buffer.concat(chunks);
    logger.log(`[VoiceIsolation] Received ${(enhancedBuffer.length / 1024).toFixed(1)} KB of enhanced audio`);

    // Upload enhanced audio alongside original
    // e.g. replies/promptId/userId_timestamp.webm → replies/promptId/userId_timestamp_enhanced.webm
    const ext = originalPath.match(/\.[^.]+$/)?.[0] || ".webm";
    const enhancedPath = originalPath.replace(ext, `_enhanced${ext}`);
    const enhancedFile = bucket.file(enhancedPath);

    await enhancedFile.save(enhancedBuffer, {
      metadata: {
        contentType: "audio/webm",
        metadata: {
          source: "elevenlabs-voice-isolation",
        },
      },
    });

    // Generate a short-lived download URL. The canonical reference is
    // `enhancedStoragePath` below; this URL is only ever consumed by re-wrapping
    // it through the audio proxy (`getAudioProxyUrl` on web + mobile), which
    // extracts the object path from the URL string (ignoring the signature) and
    // mints its own fresh short-lived URL. So a long expiry buys nothing but a
    // never-expiring credential sitting at rest in the enrichment doc (audit L4)
    // — keep it short (1 hour).
    const ENHANCED_URL_TTL_MS = 60 * 60 * 1000;
    const [enhancedUrl] = await enhancedFile.getSignedUrl({
      action: "read",
      // Date object (not a bare number) to avoid any ms-vs-seconds ambiguity.
      expires: new Date(Date.now() + ENHANCED_URL_TTL_MS),
    });

    logger.log(`[VoiceIsolation] Enhanced audio saved to ${enhancedPath}`);

    return {
      enhancedStoragePath: enhancedPath,
      enhancedAudioUrl: enhancedUrl,
    };
  }
}

export const voiceIsolationService = new VoiceIsolationService();
