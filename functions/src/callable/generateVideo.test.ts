import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * `onCall` is replaced with a pass-through so the exported callable IS the
 * handler. `HttpsError` gets a minimal stand-in that keeps the error code
 * addressable — the code is the contract clients branch on.
 */
vi.mock("firebase-functions/v2/https", () => {
    class HttpsError extends Error {
        constructor(public readonly code: string, message: string) {
            super(message);
            this.name = "HttpsError";
        }
    }
    return {
        HttpsError,
        onCall: (_opts: unknown, handler: unknown) => handler,
    };
});

vi.mock("firebase-functions/logger", () => ({
    log: vi.fn(),
    error: vi.fn(),
}));

/**
 * Firestore stand-in backed by a plain object: `store[collection][id]`.
 * `undefined` means the document does not exist.
 */
const store: Record<string, Record<string, Record<string, unknown>>> = {};
const canonicalUpdates: Array<{ collection: string; id: string; data: unknown }> = [];

vi.mock("../admin", () => ({
    db: {
        collection: (collection: string) => ({
            doc: (id: string) => ({
                get: async () => {
                    const data = store[collection]?.[id];
                    return { exists: data !== undefined, data: () => data };
                },
                update: async (data: unknown) => {
                    canonicalUpdates.push({ collection, id, data });
                },
            }),
        }),
    },
}));

const generateWaveformVideo = vi.fn();
vi.mock("../services/videoService", () => ({
    generateWaveformVideo: (...args: unknown[]) => generateWaveformVideo(...args),
}));

/** Enrichment docs live in their own store, keyed by reply id. */
const enrichmentStore: Record<string, Record<string, unknown>> = {};
const enrichmentWrites: Array<{ id: string; data: unknown }> = [];

vi.mock("../services/enrichmentStorage", () => ({
    // `db` is injected by the caller now, so the mock takes (and ignores) it.
    replyEnrichmentRef: (_db: unknown, id: string) => ({
        get: async () => ({ data: () => enrichmentStore[id] }),
        set: async (data: Record<string, unknown>) => {
            enrichmentWrites.push({ id, data });
            enrichmentStore[id] = { ...enrichmentStore[id], ...data };
        },
    }),
}));

import { HttpsError } from "firebase-functions/v2/https";
import { generateSocialVideo } from "./generateVideo";

type CallableRequest = {
    auth?: { uid: string };
    data: Record<string, unknown>;
};
const handler = generateSocialVideo as unknown as (
    request: CallableRequest,
) => Promise<{ videoUrl: string; storagePath: string; cached: boolean }>;

/** Assert a rejection carries the expected Functions error code. */
async function expectCode(promise: Promise<unknown>, code: string) {
    await expect(promise).rejects.toBeInstanceOf(HttpsError);
    await promise.catch((e: HttpsError) => expect(e.code).toBe(code));
}

const UID = "user-1";

beforeEach(() => {
    for (const k of Object.keys(store)) delete store[k];
    for (const k of Object.keys(enrichmentStore)) delete enrichmentStore[k];
    canonicalUpdates.length = 0;
    enrichmentWrites.length = 0;
    generateWaveformVideo.mockReset();
    generateWaveformVideo.mockResolvedValue({
        videoUrl: "https://cdn.example.com/v.mp4",
        storagePath: "videos/replies/v/9x16.mp4",
    });

    store.users = { [UID]: { handle: "brad" } };
    store.prompts = {
        "prompt-1": {
            authorId: UID,
            title: "A prompt",
            audioUrl: "https://example.com/a.webm",
        },
    };
    store.replies = {
        "reply-1": {
            authorId: UID,
            promptId: "prompt-1",
            audioUrl: "https://example.com/r.webm",
        },
    };
});

describe("generateSocialVideo — request validation", () => {
    it("rejects an unauthenticated call", async () => {
        await expectCode(
            handler({ data: { entityType: "prompt", entityId: "prompt-1" } }),
            "unauthenticated",
        );
    });

    it.each([undefined, "", "user", "Prompt", "../prompts"])(
        "rejects entityType %o",
        async (entityType) => {
            await expectCode(
                handler({ auth: { uid: UID }, data: { entityType, entityId: "prompt-1" } }),
                "invalid-argument",
            );
        },
    );

    it("rejects a missing entityId", async () => {
        await expectCode(
            handler({ auth: { uid: UID }, data: { entityType: "prompt" } }),
            "invalid-argument",
        );
    });

    it("rejects an unsupported aspectRatio", async () => {
        await expectCode(
            handler({
                auth: { uid: UID },
                data: { entityType: "prompt", entityId: "prompt-1", aspectRatio: "4:3" },
            }),
            "invalid-argument",
        );
    });

    it("never touches Firestore when validation fails", async () => {
        await handler({ auth: { uid: UID }, data: { entityType: "nope" } }).catch(() => {});
        expect(canonicalUpdates).toHaveLength(0);
        expect(generateWaveformVideo).not.toHaveBeenCalled();
    });
});

describe("generateSocialVideo — ownership", () => {
    it("rejects a missing entity", async () => {
        await expectCode(
            handler({
                auth: { uid: UID },
                data: { entityType: "prompt", entityId: "does-not-exist" },
            }),
            "not-found",
        );
    });

    it("rejects an entity owned by somebody else", async () => {
        store.prompts["prompt-2"] = { authorId: "other-user", title: "Theirs" };
        await expectCode(
            handler({
                auth: { uid: UID },
                data: { entityType: "prompt", entityId: "prompt-2" },
            }),
            "permission-denied",
        );
        expect(generateWaveformVideo).not.toHaveBeenCalled();
    });

    it("rejects a reply owned by somebody else", async () => {
        store.replies["reply-2"] = { authorId: "other-user", promptId: "prompt-1" };
        await expectCode(
            handler({
                auth: { uid: UID },
                data: { entityType: "reply", entityId: "reply-2" },
            }),
            "permission-denied",
        );
        expect(enrichmentWrites).toHaveLength(0);
    });
});

describe("generateSocialVideo — cached results", () => {
    it("returns a prompt's cached video from the canonical doc", async () => {
        Object.assign(store.prompts["prompt-1"], {
            socialVideoUrl: "https://cdn.example.com/cached.mp4",
            socialVideoStatus: "complete",
            socialVideoStoragePath: "videos/cached.mp4",
        });

        const result = await handler({
            auth: { uid: UID },
            data: { entityType: "prompt", entityId: "prompt-1" },
        });

        expect(result).toEqual({
            videoUrl: "https://cdn.example.com/cached.mp4",
            storagePath: "videos/cached.mp4",
            cached: true,
        });
        expect(generateWaveformVideo).not.toHaveBeenCalled();
    });

    it("returns a reply's cached video from the enrichment doc", async () => {
        enrichmentStore["reply-1"] = {
            socialVideoUrl: "https://cdn.example.com/cached.mp4",
            socialVideoStatus: "complete",
            socialVideoStoragePath: "videos/cached.mp4",
        };

        const result = await handler({
            auth: { uid: UID },
            data: { entityType: "reply", entityId: "reply-1" },
        });

        expect(result.cached).toBe(true);
        expect(result.videoUrl).toBe("https://cdn.example.com/cached.mp4");
        expect(generateWaveformVideo).not.toHaveBeenCalled();
    });

    it("ignores socialVideo* left on a reply's canonical doc", async () => {
        // Post Stage 4 of the AI-enrichment split these fields live only on
        // the enrichment doc. Stale canonical values must not be served as
        // a cache hit, or a migrated reply would return a dead URL forever.
        Object.assign(store.replies["reply-1"], {
            socialVideoUrl: "https://cdn.example.com/stale.mp4",
            socialVideoStatus: "complete",
        });

        const result = await handler({
            auth: { uid: UID },
            data: { entityType: "reply", entityId: "reply-1" },
        });

        expect(result.cached).toBe(false);
        expect(result.videoUrl).toBe("https://cdn.example.com/v.mp4");
        expect(generateWaveformVideo).toHaveBeenCalledTimes(1);
    });

    it("regenerates when a cached URL exists but the status is not complete", async () => {
        enrichmentStore["reply-1"] = {
            socialVideoUrl: "https://cdn.example.com/half.mp4",
            socialVideoStatus: "error",
        };

        const result = await handler({
            auth: { uid: UID },
            data: { entityType: "reply", entityId: "reply-1" },
        });

        expect(result.cached).toBe(false);
        expect(generateWaveformVideo).toHaveBeenCalledTimes(1);
    });
});

describe("generateSocialVideo — generation", () => {
    it("marks pending, generates, then writes the result to the canonical prompt", async () => {
        const result = await handler({
            auth: { uid: UID },
            data: { entityType: "prompt", entityId: "prompt-1" },
        });

        expect(canonicalUpdates.map((u) => u.data)).toEqual([
            { socialVideoStatus: "pending" },
            {
                socialVideoUrl: "https://cdn.example.com/v.mp4",
                socialVideoStoragePath: "videos/replies/v/9x16.mp4",
                socialVideoStatus: "complete",
                socialVideoSourceAudio: "https://example.com/a.webm",
            },
        ]);
        expect(result.cached).toBe(false);
        expect(enrichmentWrites).toHaveLength(0);
    });

    it("routes a reply's writes through the split-write helper, not canonical", async () => {
        await handler({
            auth: { uid: UID },
            data: { entityType: "reply", entityId: "reply-1" },
        });

        expect(canonicalUpdates).toHaveLength(0);
        expect(enrichmentWrites.map((w) => w.data)).toEqual([
            { socialVideoStatus: "pending" },
            {
                socialVideoUrl: "https://cdn.example.com/v.mp4",
                socialVideoStoragePath: "videos/replies/v/9x16.mp4",
                socialVideoStatus: "complete",
                socialVideoSourceAudio: "https://example.com/r.webm",
            },
        ]);
    });

    it("defaults to a 9:16 render and passes the prompt's own title", async () => {
        await handler({
            auth: { uid: UID },
            data: { entityType: "prompt", entityId: "prompt-1" },
        });

        expect(generateWaveformVideo).toHaveBeenCalledWith({
            audioUrl: "https://example.com/a.webm",
            storagePath: undefined,
            title: "A prompt",
            handle: "brad",
            aspectRatio: "9:16",
        });
    });

    it("overlays the parent prompt's title on a reply", async () => {
        await handler({
            auth: { uid: UID },
            data: { entityType: "reply", entityId: "reply-1", aspectRatio: "1:1" },
        });

        expect(generateWaveformVideo).toHaveBeenCalledWith(
            expect.objectContaining({ title: "A prompt", handle: "brad", aspectRatio: "1:1" }),
        );
    });

    it("falls back to placeholder text when title and handle are absent", async () => {
        store.users[UID] = {};
        store.prompts["prompt-3"] = { authorId: UID };

        await handler({
            auth: { uid: UID },
            data: { entityType: "prompt", entityId: "prompt-3" },
        });

        expect(generateWaveformVideo).toHaveBeenCalledWith(
            expect.objectContaining({ title: "Voice Prompt", handle: "anonymous" }),
        );
    });

    it("records sourceAudio from storagePath when there is no audioUrl", async () => {
        store.prompts["prompt-4"] = {
            authorId: UID,
            title: "T",
            storagePath: "prompts/user-1/a.webm",
        };

        await handler({
            auth: { uid: UID },
            data: { entityType: "prompt", entityId: "prompt-4" },
        });

        expect(canonicalUpdates[1].data).toMatchObject({
            socialVideoSourceAudio: "prompts/user-1/a.webm",
        });
    });
});

describe("generateSocialVideo — failure", () => {
    it("persists the error, then throws a generic internal error", async () => {
        generateWaveformVideo.mockRejectedValue(
            new Error("ffprobe exited with code 1: /tmp/secret-path not found"),
        );

        const promise = handler({
            auth: { uid: UID },
            data: { entityType: "prompt", entityId: "prompt-1" },
        });
        await expectCode(promise, "internal");

        // The underlying failure is recorded for the owner...
        expect(canonicalUpdates[1].data).toEqual({
            socialVideoStatus: "error",
            socialVideoError: "ffprobe exited with code 1: /tmp/secret-path not found",
        });
        // ...but is not echoed back over the wire.
        await promise.catch((e: HttpsError) => {
            expect(e.message).toBe("Video generation failed. Please try again.");
            expect(e.message).not.toContain("/tmp/secret-path");
        });
    });

    it("records the reply's failure on the enrichment doc", async () => {
        generateWaveformVideo.mockRejectedValue(new Error("boom"));

        await expectCode(
            handler({ auth: { uid: UID }, data: { entityType: "reply", entityId: "reply-1" } }),
            "internal",
        );

        expect(canonicalUpdates).toHaveLength(0);
        expect(enrichmentWrites[1].data).toEqual({
            socialVideoStatus: "error",
            socialVideoError: "boom",
        });
    });

    it("still records a failure when the thrown value carries no message", async () => {
        generateWaveformVideo.mockRejectedValue(new Error(""));

        await expectCode(
            handler({ auth: { uid: UID }, data: { entityType: "prompt", entityId: "prompt-1" } }),
            "internal",
        );

        expect(canonicalUpdates[1].data).toMatchObject({
            socialVideoStatus: "error",
            socialVideoError: "Unknown error",
        });
    });
});
