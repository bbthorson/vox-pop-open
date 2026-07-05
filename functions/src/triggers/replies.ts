/**
 * @proprietary Tier 2 — Reply triggers for AI enrichment, voice isolation,
 * and push notifications. Requires Gemini + ElevenLabs API keys.
 */
import { onDocumentCreated, onDocumentUpdated } from "firebase-functions/v2/firestore";
import * as logger from "firebase-functions/logger";
import * as admin from "firebase-admin";
import { ReplyRecordSchema } from "@antiphony/shared";
import { db } from "../admin";
import { aiService } from "../services/aiService";
import { voiceIsolationService } from "../services/voiceIsolationService";
import { computePeaks } from "../services/waveformService";
import {
    dualWriteReplyUpdate,
    dualWriteReplyUpdateInTransaction,
    replyEnrichmentRef,
} from "../services/replyEnrichmentDualWrite";

export const onReplyCreated = onDocumentCreated(
    "replies/{replyId}",
    async (event) => {
        const snapshot = event.data;
        if (!snapshot) {
            logger.log("No data associated with the event");
            return;
        }
        const reply = snapshot.data();
        const replyId = event.params.replyId;

        const parseResult = ReplyRecordSchema.safeParse(reply);
        if (!parseResult.success) {
            logger.error(
                `Reply data for ${replyId} failed validation:`,
                parseResult.error,
            );
            return;
        }
        const validReply = parseResult.data;

        const { promptId, authorId } = validReply;

        const promptRef = db.collection("prompts").doc(promptId);
        const promptDoc = await promptRef.get();

        const recipientUserId = promptDoc.exists ? promptDoc.data()?.authorId : null;

        logger.log(
            `[onReplyCreated] New reply ${replyId} from ${authorId} for ` +
            `recipient ${recipientUserId}`,
        );

        if (!recipientUserId) {
            logger.log("Reply has no recipientUserId, skipping notification.");
            return;
        }

        const recipientUserRef = db
            .collection("users")
            .doc(recipientUserId);

        try {
            const recipientUserDoc = await recipientUserRef.get();

            if (!recipientUserDoc.exists) {
                logger.log(
                    "[onReplyCreated] Recipient user document " +
                    `${recipientUserId} not found.`,
                );
                return;
            }

            const recipientUserData = recipientUserDoc.data();
            const fcmDoc = await db.collection("users").doc(recipientUserId)
                .collection("private_data").doc("fcm").get();
            const tokens: string[] = fcmDoc.exists ? (fcmDoc.data()?.tokens || []) : [];
            const currentUnreadCount = recipientUserData?.unreadReplyCount || 0;
            const newUnreadCount = currentUnreadCount + 1;

            await recipientUserRef.update({
                unreadReplyCount: admin.firestore.FieldValue.increment(1),
                lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            logger.log(
                "[onReplyCreated] Updated unread count for user " +
                `${recipientUserId} to ${newUnreadCount}`,
            );

            if (tokens.length === 0) {
                logger.log(
                    "[onReplyCreated] No FCM tokens found for user " +
                    `${recipientUserId}.`,
                );
                return;
            }

            const senderSnap = await db.collection("users").doc(validReply.authorId).get();
            const senderDoc = senderSnap.exists ? senderSnap.data() : null;
            const senderName = senderDoc?.handle || senderDoc?.displayName || "Someone";
            const notificationTitle = `New reply from ${senderName}`;
            const notificationBody = "Reply to your prompt";
            // Deep-links to the PUBLIC prompt page `/@handle/promptId`, which is
            // served by apps/public on `prompts.` — NOT the inbox dashboard on
            // `inbox.`. Defaulting to inbox. would 404 (that route only exists in
            // apps/public). Strip trailing slashes so a slash-suffixed
            // APP_BASE_URL doesn't produce `//@handle`.
            const baseUrl = (process.env.APP_BASE_URL || process.env.NEXT_PUBLIC_BASE_URL || "https://prompts.voxpop.audio").replace(/\/+$/, "");
            const handle = encodeURIComponent(recipientUserData?.handle || "");
            const clickUrl =
                `${baseUrl}/@${handle}` +
                `/${encodeURIComponent(validReply.promptId || "")}`;

            const fcmMessage = {
                notification: {
                    title: notificationTitle,
                    body: notificationBody,
                },
                data: {
                    url: clickUrl,
                    replyId: replyId,
                },
                // icon is web-push-specific; badge count goes in APNS for iOS.
                // Both were previously on the top-level notification object,
                // which FCM HTTP v1 API rejects.
                webpush: {
                    notification: {
                        icon: "/icons/icon-192x192.png",
                    },
                    // The web notification is auto-displayed by the FCM SW SDK
                    // (we no longer call showNotification in sw.js, to avoid the
                    // double-notification). fcmOptions.link is what the
                    // auto-displayed notification opens on click — data.url is
                    // not reliably present on SDK-rendered notifications.
                    fcmOptions: {
                        link: clickUrl,
                    },
                },
                apns: {
                    payload: {
                        aps: {
                            badge: newUnreadCount,
                        },
                    },
                },
                tokens: tokens,
            };

            logger.log(
                "[onReplyCreated] Sending notification to tokens:",
                tokens,
            );

            const response = await admin.messaging().sendEachForMulticast(fcmMessage);
            if (response.failureCount > 0) {
                const tokensToRemove: Promise<admin.firestore.WriteResult>[] = [];
                response.responses.forEach((resp, idx) => {
                    if (!resp.success) {
                        const error = resp.error;
                        logger.error(
                            "[onReplyCreated] Failure sending notification to " +
                            `${tokens[idx]}:`,
                            error,
                        );
                        if (
                            error &&
                            (error.code === "messaging/invalid-registration-token" ||
                                error.code === "messaging/registration-token-not-registered")
                        ) {
                            const fcmRef = recipientUserRef.collection("private_data").doc("fcm");
                            tokensToRemove.push(
                                fcmRef.update({
                                    tokens: admin.firestore.FieldValue.arrayRemove(
                                        tokens[idx],
                                    ),
                                }),
                            );
                        }
                    }
                });
                if (tokensToRemove.length > 0) {
                    await Promise.all(tokensToRemove);
                    logger.log("[onReplyCreated] Stale tokens cleaned up.");
                }
            }
        } catch (error) {
            logger.error(
                "[onReplyCreated] A critical error occurred for user " +
                `${recipientUserId}:`,
                error,
            );
        }
    },
);

export const trackNewReplier = onDocumentCreated(
    "replies/{replyId}",
    async (event) => {
        const snapshot = event.data;
        if (!snapshot) {
            logger.log("No data associated with the event");
            return;
        }
        const replyId = event.params.replyId;

        const parseResult = ReplyRecordSchema.safeParse(snapshot.data());
        if (!parseResult.success) {
            logger.error(
                `[trackNewReplier] Reply data for ${replyId} failed validation:`,
                parseResult.error,
            );
            return;
        }
        const { promptId, authorId } = parseResult.data;

        const promptDoc = await db.collection("prompts").doc(promptId).get();
        const recipientUserId = promptDoc.exists ? promptDoc.data()?.authorId : null;

        if (!recipientUserId || !authorId || recipientUserId === authorId) {
            logger.log(
                "[trackNewReplier] Reply is missing data or is a self-reply, " +
                "skipping replier tracking.",
            );
            return;
        }

        const authorRef = db.collection("users").doc(recipientUserId);
        const replierRef = authorRef.collection("repliers").doc(authorId);

        try {
            // Use a transaction to atomically check + create replier doc + increment count
            await db.runTransaction(async (transaction) => {
                const replierDoc = await transaction.get(replierRef);

                if (!replierDoc.exists) {
                    logger.log(
                        `[trackNewReplier] New unique replier ${authorId} for ` +
                        `author ${recipientUserId}.`,
                    );

                    const replierUserDoc = await transaction.get(
                        db.collection("users").doc(authorId),
                    );

                    transaction.set(replierRef, {
                        handle: replierUserDoc.data()?.handle || replierUserDoc.data()?.displayName,
                        firstReplyAt: admin.firestore.FieldValue.serverTimestamp(),
                    });
                    transaction.update(authorRef, {
                        newReplierCount: admin.firestore.FieldValue.increment(1),
                    });
                    logger.log(
                        "[trackNewReplier] Incremented new replier count for author " +
                        `${recipientUserId}`,
                    );
                }
            });
        } catch (error) {
            logger.error(
                "[trackNewReplier] Failed to process replier tracking for " +
                `reply ${replyId}:`,
                error,
            );
        }
    },
);

export const markRepliesAsRead = onDocumentUpdated(
    "replies/{replyId}",
    async (event) => {
        const before = event.data?.before.data();
        const after = event.data?.after.data();

        if (!before || !after) {
            logger.log("[markRepliesAsRead] No data associated with the event");
            return;
        }

        const beforeReadBy = before.readBy || [];
        const afterReadBy = after.readBy || [];

        if (afterReadBy.length > beforeReadBy.length) {
            const newReader = afterReadBy.find(
                (id: string) => !beforeReadBy.includes(id),
            );
            if (newReader) {
                try {
                    await db.collection("users").doc(newReader).update({
                        unreadReplyCount: admin.firestore.FieldValue.increment(-1),
                    });
                    logger.log(
                        `[markRepliesAsRead] Decremented unread count for user ${newReader}`,
                    );
                } catch (error) {
                    logger.error(
                        "[markRepliesAsRead] Failed to decrement unread count for " +
                        `user ${newReader}:`,
                        error,
                    );
                }
            }
        }
    },
);

/** Paid tiers that unlock voice isolation (external API cost). */
const VOICE_ISOLATION_TIERS = new Set(["creator_pro"]);

/**
 * Minimum audio duration (seconds) required to run AI transcription.
 * Replies shorter than this are marked `aiStatus: "skipped_too_short"` — they're
 * almost always accidental taps, pocket submissions, or sub-second hangup spam
 * that aren't worth the Gemini call or a transcript.
 */
const MIN_TRANSCRIBE_DURATION_SEC = 3;

/**
 * Look up the prompt author's tier. Returns "free" if anything goes wrong.
 */
async function getPromptAuthorTier(promptId: string): Promise<string> {
    try {
        const promptDoc = await db.collection("prompts").doc(promptId).get();
        const authorId = promptDoc.data()?.authorId;
        if (!authorId) return "free";
        const userDoc = await db.collection("users").doc(authorId).get();
        return userDoc.data()?.tier || "free";
    } catch (err) {
        logger.warn("[getPromptAuthorTier] Failed to look up tier, defaulting to free:", err);
        return "free";
    }
}

export const transcribeAndScore = onDocumentCreated(
    {
        document: "replies/{replyId}",
        memory: "1GiB",
        timeoutSeconds: 300,
        secrets: ["GEMINI_API_KEY", "ELEVENLABS_API_KEY"],
    },
    async (event) => {
        const snapshot = event.data;
        if (!snapshot) {
            logger.log("No data associated with the event");
            return;
        }
        const replyId = event.params.replyId;
        const replyData = snapshot.data();

        if (!replyData.audioUrl) {
            logger.log(`Reply ${replyId} has no audioUrl, skipping AI.`);
            return;
        }

        // Idempotency guard against re-fires (retries / backfills).
        // `aiStatus` lives on the enrichment doc post Stage 4 of the
        // AI-enrichment split.
        const priorEnrichment = (await replyEnrichmentRef(replyId).get()).data();
        const priorAiStatus = priorEnrichment?.aiStatus;
        if (
            priorAiStatus === "complete" ||
            priorAiStatus === "pending" ||
            priorAiStatus === "skipped_too_short"
        ) {
            return;
        }

        // Set pending status — routes to the enrichment doc via the
        // split-write helper (specs/ai-enrichment-split.md).
        await dualWriteReplyUpdate(replyId, { aiStatus: "pending" });

        const updateData: Record<string, unknown> = {};

        // Voice isolation for paid tiers — clean audio before transcription
        let audioUrlForTranscription = replyData.audioUrl;
        let storagePathForTranscription = replyData.storagePath;

        const tier = await getPromptAuthorTier(replyData.promptId);
        if (VOICE_ISOLATION_TIERS.has(tier) && process.env.ELEVENLABS_API_KEY) {
            try {
                logger.log(`[transcribeAndScore] Prompt author is ${tier}, running voice isolation for reply ${replyId}`);
                const isolation = await voiceIsolationService.isolateVoice(
                    replyData.audioUrl,
                    replyData.storagePath,
                );
                updateData.enhancedAudioUrl = isolation.enhancedAudioUrl;
                updateData.enhancedStoragePath = isolation.enhancedStoragePath;
                // Use enhanced audio for transcription
                storagePathForTranscription = isolation.enhancedStoragePath;
                audioUrlForTranscription = isolation.enhancedAudioUrl;
                logger.log(`[transcribeAndScore] Voice isolation complete for reply ${replyId}`);
            } catch (err) {
                logger.warn(`[transcribeAndScore] Voice isolation failed for reply ${replyId}, falling back to original audio:`, err);
                // Non-fatal — continue with original audio
            }
        }

        // Waveform runs first so we know the duration before deciding whether
        // to pay for a Gemini call. Peaks + duration are written in either
        // branch below.
        const waveform = await computePeaks(replyData.audioUrl, replyData.storagePath).catch((err) => {
            logger.warn(`Waveform computation failed for reply ${replyId}:`, err);
            return null;
        });

        if (waveform) {
            updateData.waveformPeaks = waveform.peaks;
            updateData.audioDurationSec = waveform.durationSec;
            logger.log(`Waveform peaks computed for reply ${replyId}: ${waveform.peaks.length} bins, duration=${waveform.durationSec.toFixed(2)}s`);
        }

        // Duration gate: skip AI for clips under the threshold. Still persist
        // waveform + duration so the UI can render "Too short · Xs".
        // Split-write routes `aiStatus` to the enrichment doc and the
        // waveform fields to canonical (per spec § 5).
        if (waveform && waveform.durationSec < MIN_TRANSCRIBE_DURATION_SEC) {
            logger.log(`Reply ${replyId} is ${waveform.durationSec.toFixed(2)}s (< ${MIN_TRANSCRIBE_DURATION_SEC}s); skipping AI enrichment.`);
            await dualWriteReplyUpdate(replyId, {
                ...updateData,
                aiStatus: "skipped_too_short",
            });
            return;
        }

        // Normal path — run AI enrichment.
        try {
            const aiResult = await aiService.enrichAudio(
                audioUrlForTranscription,
                storagePathForTranscription,
                true,
            );
            Object.assign(updateData, {
                transcription: aiResult.transcription,
                sentiment: aiResult.sentiment,
                energyLevel: aiResult.energyLevel,
                engagementScore: aiResult.engagementScore,
                aiLabels: aiResult.tags,
                aiSummary: aiResult.summary,
                notes: aiResult.summary,
                aiStatus: "complete",
            });
            logger.log(`AI analysis complete for reply ${replyId}`);
        } catch (err) {
            logger.error(`Error processing AI for reply ${replyId}:`, err);
            Object.assign(updateData, {
                aiStatus: "error",
                aiError: (err as Error).message || "Unknown error",
            });
        }

        // Success path bundles the reply update with a per-prompt aggregate
        // bump in a transaction so the two stay consistent under concurrent
        // writes and re-runs. The transaction re-reads the reply's current
        // aiStatus + status so it can short-circuit double-counts (a backfill
        // that flips error→complete and re-fires this path must not increment
        // twice) and respect status flips that happened during enrichment.
        if (updateData.aiStatus === "complete") {
            const engagementScore = updateData.engagementScore as number | undefined;
            const sentiment = updateData.sentiment as string | undefined;
            const sentimentKey = sentiment === "Positive" ? "positive"
                : sentiment === "Negative" ? "negative"
                : sentiment === "Neutral" ? "neutral"
                : null;
            const promptRef = db.collection("prompts").doc(replyData.promptId);

            await db.runTransaction(async (t) => {
                // All reads before writes (Firestore txn rule). The
                // double-increment guard keys off the prior `aiStatus`,
                // which lives on the enrichment doc post Stage 4.
                const [replyDoc, enrichmentDoc] = await Promise.all([
                    t.get(snapshot.ref),
                    t.get(replyEnrichmentRef(replyId)),
                ]);
                // The AI work above can take minutes — the reply may have
                // been deleted in the interim. Bail before writes so the
                // transaction doesn't fail trying to update a missing doc.
                if (!replyDoc.exists) {
                    logger.warn(`Reply ${replyId} was deleted during AI enrichment; aborting aggregate update.`);
                    return;
                }
                const currentReplyData = replyDoc.data();
                const prevAiStatus = enrichmentDoc.data()?.aiStatus;
                const currentStatus = currentReplyData?.status ?? "live";

                // Split-write the reply update inside the transaction so
                // the canonical write, the enrichment write, and the
                // prompt-aggregate update all commit atomically.
                dualWriteReplyUpdateInTransaction(t, replyId, updateData);

                // Idempotency: a reply that already completed enrichment must
                // not double-increment if this path fires again.
                if (prevAiStatus === "complete") return;
                // Aggregates count live replies only; flip path handles the rest.
                if (currentStatus !== "live") return;
                if (typeof engagementScore !== "number" || !sentimentKey) return;

                t.update(promptRef, {
                    engagementScoreSum: admin.firestore.FieldValue.increment(engagementScore),
                    engagementScoreCount: admin.firestore.FieldValue.increment(1),
                    [`sentimentCounts.${sentimentKey}`]: admin.firestore.FieldValue.increment(1),
                });
            });
        } else {
            // Non-complete path (e.g. aiStatus: "error"). Split-write so
            // the enrichment doc records the failure state for the
            // hydrator.
            await dualWriteReplyUpdate(replyId, updateData);
        }
    },
);
