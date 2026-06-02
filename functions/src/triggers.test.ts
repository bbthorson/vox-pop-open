import { describe, it, expect, vi, beforeEach } from "vitest";
import { aiService } from "./services/aiService";
import { computePeaks } from "./services/waveformService";

// Mock AI Service
vi.mock("./services/aiService", () => ({
  aiService: {
    enrichAudio: vi.fn(),
  },
}));

// Mock Waveform Service — used by the duration gate in transcribeAndScore.
vi.mock("./services/waveformService", () => ({
  computePeaks: vi.fn(),
}));

// Mock firebase-admin.
//
// The mock supports the full surface transcribeAndScore touches as of the
// AI-enrichment split: the nested enrichment collection path
// (`collection('enrichments').doc('replies').collection('items').doc(id)`),
// per-doc `set` (dual-write), `runTransaction` (the aggregate increment),
// and `FieldValue` (increments). `mockUpdate` / `mockSet` are shared across
// every doc so assertions can inspect the canonical update + enrichment set
// regardless of which path produced them.
//
// `mockEnrichmentGet` is the configurable get stub for the enrichment doc
// (`enrichments/replies/items/{id}`). The idempotency guard in
// `transcribeAndScore` reads `aiStatus` from this doc — tests that exercise
// the guard set `mockEnrichmentGet.mockResolvedValueOnce(...)` before running.
// Default: `{ exists: false, data: () => ({}) }` (no prior enrichment →
// trigger proceeds normally).
const mockUpdate = vi.fn();
const mockSet = vi.fn();
const mockEnrichmentGet = vi.fn();
const mockDefaultGet = vi.fn();

vi.mock("firebase-admin", () => {
  // Produces a doc mock. `isEnrichmentItem` is true for docs under
  // `enrichments/replies/items/` — those use `mockEnrichmentGet` so tests
  // can configure the idempotency guard independently.
  const makeDoc = (isEnrichmentItem = false): Record<string, unknown> => ({
    update: mockUpdate,
    set: mockSet,
    get: isEnrichmentItem ? mockEnrichmentGet : mockDefaultGet,
    collection: vi.fn((name: string) => ({
      doc: (_id?: string) => makeDoc(name === "items"),
    })),
  });
  const mockCollection = vi.fn(() => ({ doc: (_id?: string) => makeDoc() }));
  const firestoreFn = vi.fn(() => ({
    collection: mockCollection,
    runTransaction: async (fn: (t: unknown) => unknown) =>
      fn({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        get: (ref: any) => ref.get(),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        update: (ref: any, data: unknown) => ref.update(data),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        set: (ref: any, data: unknown, opts?: unknown) => ref.set(data, opts),
      }),
  })) as unknown as { (): unknown; FieldValue: Record<string, unknown> };
  firestoreFn.FieldValue = {
    increment: (n: number) => ({ __op: "increment", n }),
    serverTimestamp: () => ({ __op: "serverTimestamp" }),
    arrayUnion: (...v: unknown[]) => ({ __op: "arrayUnion", v }),
    arrayRemove: (...v: unknown[]) => ({ __op: "arrayRemove", v }),
    delete: () => ({ __op: "delete" }),
  };
  return {
    apps: [],
    initializeApp: vi.fn(),
    firestore: firestoreFn,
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
  warn: vi.fn(),
}));

// Import the functions AFTER mocking
import { transcribeAndScore, onPromptCreatedTranscription } from "./index";

describe("Cloud Function Triggers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default enrichment doc: no prior enrichment → trigger proceeds.
    mockEnrichmentGet.mockResolvedValue({ exists: false, data: () => ({}) });
    // Default canonical doc: generic data (used for prompt/user lookups).
    mockDefaultGet.mockResolvedValue({ exists: true, data: () => ({ authorId: "user-123" }) });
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

    it("should call aiService and write AI result to enrichment doc", async () => {
      const replyData = {
        audioUrl: "https://example.com/audio.webm",
        storagePath: "replies/123.webm",
      };
      const event = {
        data: {
          data: () => replyData,
          // `ref` needs `get` too — the success path's aggregate transaction
          // does `t.get(snapshot.ref)` to read currentStatus before writing.
          ref: {
            update: mockUpdate,
            get: vi.fn().mockResolvedValue({ exists: true, data: () => replyData }),
          },
        },
        params: { replyId: "reply-123" },
      };

      vi.mocked(computePeaks).mockResolvedValue({
        peaks: [0.1, 0.5, 0.3],
        durationSec: 10,
      });

      vi.mocked(aiService.enrichAudio).mockResolvedValue({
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
      // AI-derived fields land on the enrichment doc (set with merge), not
      // the canonical reply. Waveform fields stay on canonical (mockUpdate).
      expect(mockSet).toHaveBeenCalledWith(
        expect.objectContaining({
          transcription: "Mocked transcript",
          aiStatus: "complete",
        }),
        { merge: true },
      );
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          waveformPeaks: [0.1, 0.5, 0.3],
          audioDurationSec: 10,
        }),
      );
    });

    it("should skip AI and mark skipped_too_short when audio is under the threshold", async () => {
      const replyData = {
        audioUrl: "https://example.com/audio.webm",
        storagePath: "replies/short.webm",
      };
      const event = {
        data: {
          data: () => replyData,
          ref: { update: mockUpdate },
        },
        params: { replyId: "reply-short" },
      };

      vi.mocked(computePeaks).mockResolvedValue({
        peaks: [0.1, 0.2],
        durationSec: 1.4,
      });

      // @ts-expect-error - simulating firestore event
      await transcribeAndScore.run(event);

      // Gemini should not be called for short audio
      expect(aiService.enrichAudio).not.toHaveBeenCalled();

      // aiStatus goes to the enrichment doc (mockSet); waveform stays on canonical (mockUpdate).
      expect(mockSet).toHaveBeenCalledWith(
        expect.objectContaining({ aiStatus: "skipped_too_short" }),
        { merge: true },
      );
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          audioDurationSec: 1.4,
          waveformPeaks: [0.1, 0.2],
        }),
      );
    });

    it("should be idempotent for replies already marked skipped_too_short", async () => {
      // The idempotency guard reads aiStatus from the enrichment doc, not the
      // canonical reply. Configure the enrichment mock to return the prior state.
      mockEnrichmentGet.mockResolvedValueOnce({
        exists: true,
        data: () => ({ aiStatus: "skipped_too_short" }),
      });

      const event = {
        data: {
          data: () => ({
            audioUrl: "https://example.com/audio.webm",
          }),
          ref: { update: mockUpdate },
        },
        params: { replyId: "reply-already-skipped" },
      };

      // @ts-expect-error - simulating firestore event
      await transcribeAndScore.run(event);

      expect(computePeaks).not.toHaveBeenCalled();
      expect(aiService.enrichAudio).not.toHaveBeenCalled();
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

      vi.mocked(aiService.enrichAudio).mockResolvedValue({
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
