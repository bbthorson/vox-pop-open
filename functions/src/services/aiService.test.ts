import { describe, it, expect, vi, beforeEach } from "vitest";
import { AIService } from "./aiService";

// Mock @google/genai
vi.mock("@google/genai", () => {
  class MockGoogleGenAI {
    models = {
      generateContent: vi.fn().mockResolvedValue({
        text: JSON.stringify({
          transcription: "Mocked transcription",
          sentiment: "Positive",
          energyLevel: "High",
          engagementScore: 9,
          tags: ["mock", "test"],
          summary: "Mocked summary",
        }),
      }),
    };
  }

  return {
    GoogleGenAI: MockGoogleGenAI,
  };
});

// Mock firebase-admin
vi.mock("firebase-admin", () => ({
  storage: vi.fn(() => ({
    bucket: vi.fn(() => ({
      name: "test-bucket",
      file: vi.fn(() => ({
        download: vi.fn().mockResolvedValue([Buffer.from("fake-audio-data")]),
      })),
    })),
  })),
}));

describe("AIService", () => {
  let service: AIService;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.GEMINI_API_KEY = "test-api-key";
    service = new AIService();
  });

  it("should enrich audio from storagePath", async () => {
    const result = await service.enrichAudio(undefined, "replies/123.webm");
    expect(result.transcription).toBe("Mocked transcription");
  });

  it("should enrich audio from audioUrl", async () => {
    const audioUrl = "https://firebasestorage.googleapis.com/v0/b/vox-pop-simple.appspot.com/o/replies%2F123.webm?alt=media";
    const result = await service.enrichAudio(audioUrl);
    expect(result.transcription).toBe("Mocked transcription");
  });

  it("should throw error if no audio URL or storage path provided", async () => {
    await expect(service.enrichAudio(undefined, undefined)).rejects.toThrow(
      "No audio URL or storage path provided",
    );
  });

  it("should throw error if GEMINI_API_KEY is not set", async () => {
    delete process.env.GEMINI_API_KEY;
    await expect(service.enrichAudio(undefined, "prompts/123.webm")).rejects.toThrow(
      "GEMINI_API_KEY is not set",
    );
  });

  it("should handle prompt-specific enrichment", async () => {
    const result = await service.enrichAudio(undefined, "prompts/123.webm", false);
    expect(result.transcription).toBe("Mocked transcription");
  });
});
