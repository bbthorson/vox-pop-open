import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock chains: db.collection(...).doc(...).update(...) and
// .set(..., { merge: true }). Capturing the calls lets us assert
// destinations + payloads per test case.
const updateMock = vi.fn().mockResolvedValue(undefined);
const setMock = vi.fn().mockResolvedValue(undefined);

// Reference identity matters for some assertions below — keep these
// stable across calls.
const repliesDocRef = { __kind: "replies-doc" } as const;
const enrichmentDocRef = { __kind: "enrichment-doc" } as const;

vi.mock("../admin", () => {
    const enrichmentItemsCollection = {
        doc: vi.fn((_id: string) => ({
            ...enrichmentDocRef,
            set: setMock,
        })),
    };
    const enrichmentRepliesDoc = {
        collection: vi.fn((name: string) => {
            if (name === "items") return enrichmentItemsCollection;
            throw new Error(`Unexpected enrichment sub-collection: ${name}`);
        }),
    };
    const enrichmentsCollection = {
        doc: vi.fn((name: string) => {
            if (name === "replies") return enrichmentRepliesDoc;
            throw new Error(`Unexpected enrichments doc: ${name}`);
        }),
    };
    const repliesCollection = {
        doc: vi.fn((_id: string) => ({
            ...repliesDocRef,
            update: updateMock,
        })),
    };
    return {
        db: {
            collection: vi.fn((name: string) => {
                if (name === "replies") return repliesCollection;
                if (name === "enrichments") return enrichmentsCollection;
                throw new Error(`Unexpected collection: ${name}`);
            }),
        },
    };
});

import {
    splitReplyUpdate,
    dualWriteReplyUpdate,
    dualWriteReplyUpdateInTransaction,
} from "./replyEnrichmentDualWrite";

beforeEach(() => {
    updateMock.mockClear();
    setMock.mockClear();
});

describe("splitReplyUpdate", () => {
    it("routes AI-cluster fields to enrichment only — canonical is null when nothing non-AI remains", () => {
        const { canonical, enrichment } = splitReplyUpdate({
            aiStatus: "complete",
            aiSummary: "Hi there",
            transcription: "Hello world",
            sentiment: "Positive",
        });
        // Post Stage 4: AI fields no longer live on canonical, so an
        // AI-only update produces no canonical payload.
        expect(canonical).toBeNull();
        expect(enrichment).toEqual({
            aiStatus: "complete",
            aiSummary: "Hi there",
            transcription: "Hello world",
            sentiment: "Positive",
        });
    });

    it("keeps waveformPeaks and audioDurationSec canonical-only (per spec § 5) and splits mixed updates", () => {
        const { canonical, enrichment } = splitReplyUpdate({
            waveformPeaks: [0.1, 0.5, 0.3],
            audioDurationSec: 12.5,
            aiStatus: "complete",
        });
        expect(canonical).toEqual({
            waveformPeaks: [0.1, 0.5, 0.3],
            audioDurationSec: 12.5,
        });
        expect(enrichment).toEqual({ aiStatus: "complete" });
    });

    it("returns null enrichment when the update has no AI-cluster fields", () => {
        const { canonical, enrichment } = splitReplyUpdate({
            waveformPeaks: [0.1],
            audioDurationSec: 5.0,
        });
        expect(canonical).toEqual({ waveformPeaks: [0.1], audioDurationSec: 5.0 });
        // Skip the enrichment write entirely when there's nothing to write
        // (avoids creating an empty doc).
        expect(enrichment).toBeNull();
    });

    it("routes `notes` (initial AI-summary default) to the enrichment doc", () => {
        // `transcribeAndScore` writes `notes: aiResult.summary` as a default
        // initial value; the hydrator only reads notes from enrichment, so
        // it must land there. Manual user edits via `updateReplyNotes`
        // already write directly to the enrichment doc.
        const { canonical, enrichment } = splitReplyUpdate({
            notes: "AI-generated summary",
            transcription: "Hello world",
        });
        expect(canonical).toBeNull();
        expect(enrichment).toEqual({
            notes: "AI-generated summary",
            transcription: "Hello world",
        });
    });

    it("includes voice-isolation and social-video fields in the enrichment set", () => {
        const { canonical, enrichment } = splitReplyUpdate({
            enhancedAudioUrl: "https://example.com/enhanced.webm",
            enhancedStoragePath: "/audio/enhanced/r1.webm",
            socialVideoUrl: "https://example.com/r1.mp4",
            socialVideoStoragePath: "/video/r1.mp4",
            socialVideoStatus: "complete",
            socialVideoError: undefined,
            socialVideoSourceAudio: "https://example.com/audio.webm",
        });
        expect(canonical).toBeNull();
        expect(enrichment).toEqual({
            enhancedAudioUrl: "https://example.com/enhanced.webm",
            enhancedStoragePath: "/audio/enhanced/r1.webm",
            socialVideoUrl: "https://example.com/r1.mp4",
            socialVideoStoragePath: "/video/r1.mp4",
            socialVideoStatus: "complete",
            socialVideoError: undefined,
            socialVideoSourceAudio: "https://example.com/audio.webm",
        });
    });
});

describe("dualWriteReplyUpdate", () => {
    it("routes AI-only updates to enrichment only — no canonical write", async () => {
        await dualWriteReplyUpdate("reply-1", {
            aiStatus: "complete",
            transcription: "Hello",
        });
        expect(updateMock).not.toHaveBeenCalled();
        expect(setMock).toHaveBeenCalledTimes(1);
        expect(setMock).toHaveBeenCalledWith(
            { aiStatus: "complete", transcription: "Hello" },
            { merge: true },
        );
    });

    it("splits mixed updates — canonical gets non-AI fields, enrichment gets AI fields", async () => {
        await dualWriteReplyUpdate("reply-1", {
            waveformPeaks: [0.1, 0.5],
            audioDurationSec: 5.0,
            aiStatus: "complete",
            transcription: "Hello",
        });
        expect(updateMock).toHaveBeenCalledTimes(1);
        expect(updateMock).toHaveBeenCalledWith({
            waveformPeaks: [0.1, 0.5],
            audioDurationSec: 5.0,
        });
        expect(setMock).toHaveBeenCalledTimes(1);
        expect(setMock).toHaveBeenCalledWith(
            { aiStatus: "complete", transcription: "Hello" },
            { merge: true },
        );
    });

    it("skips the enrichment write when no AI-cluster fields are present", async () => {
        await dualWriteReplyUpdate("reply-1", {
            waveformPeaks: [0.1],
            audioDurationSec: 5.0,
        });
        expect(updateMock).toHaveBeenCalledTimes(1);
        expect(setMock).not.toHaveBeenCalled();
    });
});

describe("dualWriteReplyUpdateInTransaction", () => {
    it("queues enrichment write only when the update is AI-only", () => {
        const txUpdate = vi.fn();
        const txSet = vi.fn();
        const tx = {
            update: txUpdate,
            set: txSet,
        } as unknown as Parameters<typeof dualWriteReplyUpdateInTransaction>[0];

        dualWriteReplyUpdateInTransaction(tx, "reply-1", {
            aiStatus: "complete",
            transcription: "Hello",
        });

        expect(txUpdate).not.toHaveBeenCalled();
        expect(txSet).toHaveBeenCalledTimes(1);
        expect(txSet).toHaveBeenCalledWith(
            expect.anything(),
            { aiStatus: "complete", transcription: "Hello" },
            { merge: true },
        );
    });

    it("queues both writes for mixed updates", () => {
        const txUpdate = vi.fn();
        const txSet = vi.fn();
        const tx = {
            update: txUpdate,
            set: txSet,
        } as unknown as Parameters<typeof dualWriteReplyUpdateInTransaction>[0];

        dualWriteReplyUpdateInTransaction(tx, "reply-1", {
            waveformPeaks: [0.1, 0.5],
            audioDurationSec: 5.0,
            aiStatus: "complete",
        });

        expect(txUpdate).toHaveBeenCalledTimes(1);
        expect(txUpdate).toHaveBeenCalledWith(
            expect.anything(),
            { waveformPeaks: [0.1, 0.5], audioDurationSec: 5.0 },
        );
        expect(txSet).toHaveBeenCalledTimes(1);
        expect(txSet).toHaveBeenCalledWith(
            expect.anything(),
            { aiStatus: "complete" },
            { merge: true },
        );
    });

    it("queues only the canonical write when no AI-cluster fields are present", () => {
        const txUpdate = vi.fn();
        const txSet = vi.fn();
        const tx = {
            update: txUpdate,
            set: txSet,
        } as unknown as Parameters<typeof dualWriteReplyUpdateInTransaction>[0];

        dualWriteReplyUpdateInTransaction(tx, "reply-1", {
            waveformPeaks: [0.1],
            audioDurationSec: 5.0,
        });

        expect(txUpdate).toHaveBeenCalledTimes(1);
        expect(txSet).not.toHaveBeenCalled();
    });
});
