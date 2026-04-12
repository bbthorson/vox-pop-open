import { describe, it, expect, vi, beforeEach } from "vitest";
import { aiService } from "./services/aiService";

// Mock AI Service
vi.mock("./services/aiService", () => ({
  aiService: {
    enrichAudio: vi.fn(),
  },
}));

// Mock firebase-admin
const mockUpdate = vi.fn();
vi.mock("firebase-admin", () => {
  const mockDoc = vi.fn(() => ({
    update: mockUpdate,
    get: vi.fn().mockResolvedValue({
      exists: true,
      data: () => ({ authorId: "user-123" }),
    }),
  }));
  const mockCollection = vi.fn(() => ({
    doc: mockDoc,
  }));
  return {
    initializeApp: vi.fn(),
    firestore: vi.fn(() => ({
      collection: mockCollection,
    })),
    storage: vi.fn(() => ({
      bucket: vi.fn(() => ({
        name: "test-bucket",
      })),
    })),
    messaging: vi.fn(() => ({
      sendEachForMulticast: vi.fn().mockResolvedValue({ failureCount: 0, responses: [] }),
    })),
  };
});

// Mock logger
vi.mock("firebase-functions/logger", () => ({
  log: vi.fn(),
  error: vi.fn(),
}));

// Import the functions AFTER mocking
import { transcribeAndScore, onPromptCreatedTranscription } from "./index";

describe("Cloud Function Triggers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("transcribeAndScore (Reply Trigger)", () => {
    it("should skip if no audioUrl", async () => {
      const event = {
        data: {
          data: () => ({}),
          ref: { update: mockUpdate },
        },
        params: { replyId: "reply-123" },
      };

      // @ts-expect-error - simulating firestore event
      await transcribeAndScore.run(event);
      expect(aiService.enrichAudio).not.toHaveBeenCalled();
    });

    it("should call aiService and update reply on success", async () => {
      const replyData = {
        audioUrl: "https://example.com/audio.webm",
        storagePath: "replies/123.webm",
      };
      const event = {
        data: {
          data: () => replyData,
          ref: { update: mockUpdate },
        },
        params: { replyId: "reply-123" },
      };

      (aiService.enrichAudio as any).mockResolvedValue({
        transcription: "Mocked transcript",
        sentiment: "Positive",
        tags: ["tag1"],
        summary: "Summary",
      });

      // @ts-expect-error - simulating firestore event
      await transcribeAndScore.run(event);

      expect(aiService.enrichAudio).toHaveBeenCalledWith(
        replyData.audioUrl,
        replyData.storagePath,
        true,
      );
      expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({
        transcription: "Mocked transcript",
        aiStatus: "complete",
      }));
    });
  });

  describe("onPromptCreatedTranscription (Prompt Trigger)", () => {
    it("should skip if no audioUrl", async () => {
      const event = {
        data: {
          data: () => ({ title: "No audio" }),
          ref: { update: mockUpdate },
        },
        params: { promptId: "prompt-123" },
      };

      // @ts-expect-error - simulating firestore event
      await onPromptCreatedTranscription.run(event);
      expect(aiService.enrichAudio).not.toHaveBeenCalled();
    });

    it("should call aiService and update prompt on success", async () => {
      const promptData = {
        audioUrl: "https://example.com/prompt.webm",
        storagePath: "prompts/123.webm",
      };
      const event = {
        data: {
          data: () => promptData,
          ref: { update: mockUpdate },
        },
        params: { promptId: "prompt-123" },
      };

      (aiService.enrichAudio as any).mockResolvedValue({
        transcription: "Creator transcript",
        tags: ["creator"],
        summary: "Creator summary",
      });

      // @ts-expect-error - simulating firestore event
      await onPromptCreatedTranscription.run(event);

      expect(aiService.enrichAudio).toHaveBeenCalledWith(
        promptData.audioUrl,
        promptData.storagePath,
        false,
      );
      expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({
        transcription: "Creator transcript",
        aiStatus: "complete",
      }));
    });
  });
});
