import { describe, it, expect, vi, beforeEach } from "vitest";
import { AIService } from "./aiService";

// Shared mock for generateContent — hoisted so tests can override it per-call
// without recreating the GoogleGenAI constructor mock each time.
const mockGenerateContent = vi.fn().mockResolvedValue({
  text: JSON.stringify({
    transcription: "Mocked transcription",
    sentiment: "Positive",
    energyLevel: "High",
    engagementScore: 9,
    tags: ["mock", "test"],
    summary: "Mocked summary",
  }),
});

// Mock @google/genai
vi.mock("@google/genai", () => {
  class MockGoogleGenAI {
    models = {
      generateContent: mockGenerateContent,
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
    // Re-install the default mock response after clearAllMocks wipes it.
    mockGenerateContent.mockResolvedValue({
      text: JSON.stringify({
        transcription: "Mocked transcription",
        sentiment: "Positive",
        energyLevel: "High",
        engagementScore: 9,
        tags: ["mock", "test"],
        summary: "Mocked summary",
      }),
    });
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

// ---------------------------------------------------------------------------
// M2 — Gemini output schema validation (prompt-injection hardening)
// ---------------------------------------------------------------------------
// These tests exercise the GeminiOutputSchema validation chokepoint inside
// `enrichAudio`. The shared `mockGenerateContent` stub is configured per-test
// via `mockResolvedValueOnce` to return specific Gemini payloads.
// ---------------------------------------------------------------------------

describe("AIService — M2 Gemini output schema validation", () => {
  let service: AIService;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.GEMINI_API_KEY = "test-api-key";
    service = new AIService();
  });

  it("accepts a clean valid payload and returns all fields", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        transcription: "Hello world",
        sentiment: "Positive",
        energyLevel: "High",
        engagementScore: 8,
        tags: ["podcast", "interview"],
        summary: "A short summary",
      }),
    });
    const result = await service.enrichAudio(undefined, "replies/ok.webm");
    expect(result.transcription).toBe("Hello world");
    expect(result.sentiment).toBe("Positive");
    expect(result.energyLevel).toBe("High");
    expect(result.engagementScore).toBe(8);
    expect(result.tags).toEqual(["podcast", "interview"]);
    expect(result.summary).toBe("A short summary");
  });

  it("clamps an out-of-range engagementScore (injection: 999 → 10), keeps the transcript", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        transcription: "Valid transcription",
        sentiment: "Neutral",
        energyLevel: "Low",
        engagementScore: 999, // out of 1–10
        tags: [],
        summary: "Summary",
      }),
    });
    const result = await service.enrichAudio(undefined, "replies/bad-score.webm");
    expect(result.engagementScore).toBe(10);
    expect(result.transcription).toBe("Valid transcription");
  });

  it("clamps a below-range engagementScore (0 → 1)", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({transcription: "t", engagementScore: 0, tags: [], summary: ""}),
    });
    const result = await service.enrichAudio(undefined, "replies/low-score.webm");
    expect(result.engagementScore).toBe(1);
  });

  it("drops a bogus sentiment enum value (injection: 'INJECTED'), keeps the transcript", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        transcription: "Legitimate transcript",
        sentiment: "INJECTED",
        energyLevel: "High",
        engagementScore: 7,
        tags: [],
        summary: "",
      }),
    });
    const result = await service.enrichAudio(undefined, "replies/bad-sentiment.webm");
    expect(result.sentiment).toBeUndefined();
    expect(result.transcription).toBe("Legitimate transcript");
    expect(result.energyLevel).toBe("High"); // valid sibling field survives
  });

  it("drops a bogus energyLevel enum value (injection: 'extreme')", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        transcription: "Legit text",
        sentiment: "Positive",
        energyLevel: "extreme", // not in enum
        engagementScore: 5,
        tags: [],
        summary: "",
      }),
    });
    const result = await service.enrichAudio(undefined, "replies/bad-energy.webm");
    expect(result.energyLevel).toBeUndefined();
    expect(result.sentiment).toBe("Positive");
  });

  it("truncates an over-long tag to the per-tag cap (does not reject)", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        transcription: "Hello",
        tags: ["a".repeat(65)], // 65 chars > MAX_TAG_LENGTH (64)
        summary: "",
      }),
    });
    const result = await service.enrichAudio(undefined, "replies/long-tag.webm");
    expect(result.tags).toEqual(["a".repeat(64)]);
  });

  it("caps the tag count to the maximum", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        transcription: "Hello",
        tags: Array.from({length: 50}, (_, i) => `t${i}`),
        summary: "",
      }),
    });
    const result = await service.enrichAudio(undefined, "replies/many-tags.webm");
    expect(result.tags).toHaveLength(20);
  });

  it("de-duplicates repeated tags", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        transcription: "Hello",
        tags: ["podcast", "podcast", "interview", "podcast"],
        summary: "",
      }),
    });
    const result = await service.enrichAudio(undefined, "replies/dup-tags.webm");
    expect(result.tags).toEqual(["podcast", "interview"]);
  });

  it("truncates an oversized summary (injection: > 2000 chars), keeps the transcript", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        transcription: "Valid",
        tags: [],
        summary: "x".repeat(2001),
      }),
    });
    const result = await service.enrichAudio(undefined, "replies/big-summary.webm");
    expect(result.summary).toHaveLength(2000);
    expect(result.transcription).toBe("Valid");
  });

  it("salvages the transcript when structured fields have wrong types", async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        transcription: "Good transcript",
        sentiment: 42, // wrong type
        engagementScore: "high", // wrong type
        tags: "not-an-array", // wrong type
        summary: {nested: true}, // wrong type
      }),
    });
    const result = await service.enrichAudio(undefined, "replies/garbage-fields.webm");
    expect(result.transcription).toBe("Good transcript");
    expect(result.sentiment).toBeUndefined();
    expect(result.engagementScore).toBeUndefined();
    expect(result.tags).toEqual([]);
    expect(result.summary).toBe("");
  });
});
