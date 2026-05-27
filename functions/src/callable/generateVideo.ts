import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as logger from "firebase-functions/logger";
import { db } from "../admin";
import { generateWaveformVideo } from "../services/videoService";
import type { AspectRatio } from "../services/videoService";
import { dualWriteReplyUpdate, replyEnrichmentRef } from "../services/replyEnrichmentDualWrite";

/**
 * HTTPS Callable: Generate a social share video for a prompt or reply.
 *
 * Callable from the Next.js API route or directly from a client.
 *
 * @param data.entityType - "prompt" or "reply"
 * @param data.entityId - The Firestore document ID
 * @param data.aspectRatio - Optional, defaults to "9:16"
 *
 * @returns { videoUrl, storagePath } on success
 */
export const generateSocialVideo = onCall(
    {
        memory: "2GiB",
        timeoutSeconds: 120,
        // Allow larger audio files to be processed
        maxInstances: 10,
    },
    async (request) => {
        // 1. Auth check
        if (!request.auth) {
            throw new HttpsError("unauthenticated", "Must be signed in");
        }
        const uid = request.auth.uid;

        // 2. Validate input
        const { entityType, entityId, aspectRatio = "9:16" } = request.data as {
            entityType?: string;
            entityId?: string;
            aspectRatio?: AspectRatio;
        };

        if (!entityType || !["prompt", "reply"].includes(entityType)) {
            throw new HttpsError(
                "invalid-argument",
                "entityType must be 'prompt' or 'reply'",
            );
        }
        if (!entityId) {
            throw new HttpsError("invalid-argument", "entityId is required");
        }
        if (!["9:16", "1:1", "16:9"].includes(aspectRatio)) {
            throw new HttpsError(
                "invalid-argument",
                "aspectRatio must be '9:16', '1:1', or '16:9'",
            );
        }

        // 3. Fetch entity and verify ownership
        const collection = entityType === "prompt" ? "prompts" : "replies";
        const docRef = db.collection(collection).doc(entityId);
        const doc = await docRef.get();

        if (!doc.exists) {
            throw new HttpsError("not-found", `${entityType} not found`);
        }

        const data = doc.data()!;

        // Verify ownership: for prompts, check authorId; for replies, check authorId
        if (data.authorId !== uid) {
            throw new HttpsError(
                "permission-denied",
                "You can only generate videos for your own content",
            );
        }

        // 4. Check for cached video. The socialVideo* fields live in the
        // enrichment doc for REPLIES as of the AI-enrichment split; prompts
        // keep them on canonical (not migrated). Read the reply's from
        // enrichment, falling back to canonical during the dual-write window
        // (Stage 4b-i); prompts read canonical directly.
        let cachedVideo: {
            url?: string;
            status?: string;
            storagePath?: string;
        };
        if (entityType === "reply") {
            const enrichment = (await replyEnrichmentRef(entityId).get()).data();
            cachedVideo = {
                url: enrichment?.socialVideoUrl ?? data.socialVideoUrl,
                status: enrichment?.socialVideoStatus ?? data.socialVideoStatus,
                storagePath: enrichment?.socialVideoStoragePath ?? data.socialVideoStoragePath,
            };
        } else {
            cachedVideo = {
                url: data.socialVideoUrl,
                status: data.socialVideoStatus,
                storagePath: data.socialVideoStoragePath,
            };
        }

        if (cachedVideo.url && cachedVideo.status === "complete") {
            logger.log("[generateSocialVideo] Returning cached video", {
                entityType,
                entityId,
            });
            return {
                videoUrl: cachedVideo.url,
                storagePath: cachedVideo.storagePath,
                cached: true,
            };
        }

        // 5. Get title and handle for overlays
        let title: string;
        let handle: string;

        if (entityType === "prompt") {
            title = data.title || "Voice Prompt";
            const userDoc = await db.collection("users").doc(uid).get();
            handle = userDoc.data()?.handle || "anonymous";
        } else {
            // For replies, get the parent prompt's title and the replier's handle
            const promptDoc = await db.collection("prompts").doc(data.promptId).get();
            title = promptDoc.data()?.title || "Voice Reply";
            const userDoc = await db.collection("users").doc(uid).get();
            handle = userDoc.data()?.handle || "anonymous";
        }

        // 6. Mark as pending — dual-write reply updates per Stage 2 of the
        // AI-enrichment split (specs/ai-enrichment-split.md). Prompts don't
        // have an enrichment doc, so the prompt branch writes canonical only.
        if (entityType === "reply") {
            await dualWriteReplyUpdate(entityId, { socialVideoStatus: "pending" });
        } else {
            await docRef.update({ socialVideoStatus: "pending" });
        }

        try {
            // 7. Generate the video
            logger.log("[generateSocialVideo] Starting generation", {
                entityType,
                entityId,
                aspectRatio,
            });

            const result = await generateWaveformVideo({
                audioUrl: data.audioUrl,
                storagePath: data.storagePath,
                title,
                handle,
                aspectRatio,
            });

            // 8. Update Firestore with the result. Same prompt-vs-reply split
            // as the pending-status write above.
            const successUpdate = {
                socialVideoUrl: result.videoUrl,
                socialVideoStoragePath: result.storagePath,
                socialVideoStatus: "complete",
                socialVideoSourceAudio: data.audioUrl || data.storagePath,
            };
            if (entityType === "reply") {
                await dualWriteReplyUpdate(entityId, successUpdate);
            } else {
                await docRef.update(successUpdate);
            }

            logger.log("[generateSocialVideo] Complete", {
                entityType,
                entityId,
                videoUrl: result.videoUrl,
            });

            return {
                videoUrl: result.videoUrl,
                storagePath: result.storagePath,
                cached: false,
            };
        } catch (error) {
            logger.error("[generateSocialVideo] Failed", {
                entityType,
                entityId,
                error,
            });

            const errorUpdate = {
                socialVideoStatus: "error",
                socialVideoError: (error as Error).message || "Unknown error",
            };
            if (entityType === "reply") {
                await dualWriteReplyUpdate(entityId, errorUpdate);
            } else {
                await docRef.update(errorUpdate);
            }

            throw new HttpsError(
                "internal",
                "Video generation failed. Please try again.",
            );
        }
    },
);
