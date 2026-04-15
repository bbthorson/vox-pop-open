/**
 * @proprietary Tier 2 — Prompt triggers for AI transcription and labeling.
 * Requires GEMINI_API_KEY.
 */
import { onDocumentCreated, onDocumentUpdated } from "firebase-functions/v2/firestore";
import * as logger from "firebase-functions/logger";
import { db } from "../admin";
import { aiService } from "../services/aiService";
import { computePeaks } from "../services/waveformService";

export const onPromptUpdated = onDocumentUpdated(
    "prompts/{promptId}",
    async (event) => {
        const before = event.data?.before.data();
        const after = event.data?.after.data();

        if (!before || !after) {
            logger.log("[onPromptUpdated] No data associated with the event");
            return;
        }

        const promptId = event.params.promptId;
        const oldStatus = before.status;
        const newStatus = after.status;

        if (oldStatus !== "archived" && newStatus === "archived") {
            logger.log(`[onPromptUpdated] Prompt ${promptId} archived. Updating replies...`);

            const repliesRef = db.collection("replies").where("promptId", "==", promptId);
            const snapshot = await repliesRef.get();

            if (snapshot.empty) {
                logger.log(`[onPromptUpdated] No replies found for prompt ${promptId}.`);
                return;
            }

            const batch = db.batch();
            let updateCount = 0;

            snapshot.docs.forEach((doc) => {
                if (doc.data().status !== "archived") {
                    batch.update(doc.ref, { status: "archived" });
                    updateCount++;
                }
            });

            if (updateCount > 0) {
                await batch.commit();
                logger.log(`[onPromptUpdated] Archived ${updateCount} replies for prompt ${promptId}.`);
            } else {
                logger.log(`[onPromptUpdated] All replies for prompt ${promptId} were already archived.`);
            }
        }
    },
);

export const onPromptCreatedTranscription = onDocumentCreated(
    {
        document: "prompts/{promptId}",
        memory: "1GiB",
        timeoutSeconds: 300,
        secrets: ["GEMINI_API_KEY"],
    },
    async (event) => {
        const snapshot = event.data;
        if (!snapshot) {
            logger.log("No data associated with the event");
            return;
        }
        const promptId = event.params.promptId;
        const promptData = snapshot.data();

        if (!promptData.audioUrl) {
            logger.log(`Prompt ${promptId} has no audioUrl, skipping AI.`);
            return;
        }

        if (promptData.aiStatus === "complete" || promptData.aiStatus === "pending") {
            return;
        }

        // Set pending status, then run AI + waveform in parallel
        await snapshot.ref.update({ aiStatus: "pending" });

        const [aiResult, peaksResult] = await Promise.allSettled([
            aiService.enrichAudio(
                promptData.audioUrl,
                promptData.storagePath,
                false,
            ),
            computePeaks(promptData.audioUrl, promptData.storagePath),
        ]);

        const updateData: Record<string, unknown> = {};

        if (aiResult.status === "fulfilled") {
            Object.assign(updateData, {
                transcription: aiResult.value.transcription,
                aiLabels: aiResult.value.tags,
                aiSummary: aiResult.value.summary,
                aiStatus: "complete",
            });
            logger.log(`AI analysis complete for prompt ${promptId}`);
        } else {
            logger.error(`Error processing AI for prompt ${promptId}:`, aiResult.reason);
            Object.assign(updateData, {
                aiStatus: "error",
                aiError: (aiResult.reason as Error).message || "Unknown error",
            });
        }

        if (peaksResult.status === "fulfilled" && peaksResult.value) {
            updateData.waveformPeaks = peaksResult.value.peaks;
            logger.log(`Waveform peaks computed for prompt ${promptId}: ${peaksResult.value.peaks.length} bins, duration=${peaksResult.value.durationSec.toFixed(2)}s`);
        } else if (peaksResult.status === "rejected") {
            logger.warn(`Waveform computation failed for prompt ${promptId}:`, peaksResult.reason);
        }

        await snapshot.ref.update(updateData);
    },
);
