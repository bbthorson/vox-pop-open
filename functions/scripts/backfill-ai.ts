/**
 * Backfill existing replies through the Gemini AI pipeline.
 *
 * Processes replies that haven't been through AI enrichment yet
 * (missing aiStatus or aiStatus === 'error'). Runs transcription,
 * sentiment analysis, and waveform computation.
 *
 * Usage:
 *   GEMINI_API_KEY=<key> npx tsx scripts/backfill-ai.ts [--dry-run] [--limit N] [--include-errors]
 *
 * Options:
 *   --dry-run         List replies that would be processed without running AI
 *   --limit N         Process at most N replies (default: all)
 *   --include-errors  Also reprocess replies with aiStatus === 'error'
 */

import * as admin from "firebase-admin";

// Initialize Firebase Admin before importing services that depend on it
const app = admin.initializeApp({
    storageBucket: "vox-pop-simple.firebasestorage.app",
});
const db = admin.firestore();

// Now import services (they use admin.firestore() internally)
import { AIService } from "../src/services/aiService";
import { computePeaks } from "../src/services/waveformService";

const aiService = new AIService();

interface BackfillOptions {
    dryRun: boolean;
    limit: number;
    includeErrors: boolean;
}

function parseArgs(): BackfillOptions {
    const args = process.argv.slice(2);
    const options: BackfillOptions = {
        dryRun: args.includes("--dry-run"),
        limit: 0, // 0 = no limit
        includeErrors: args.includes("--include-errors"),
    };

    const limitIdx = args.indexOf("--limit");
    if (limitIdx !== -1 && args[limitIdx + 1]) {
        options.limit = parseInt(args[limitIdx + 1], 10);
    }

    return options;
}

async function getRepliesNeedingBackfill(options: BackfillOptions): Promise<admin.firestore.QueryDocumentSnapshot[]> {
    const results: admin.firestore.QueryDocumentSnapshot[] = [];

    // Fetch all live replies and filter client-side (avoids composite index requirement)
    const snap = await db.collection("replies")
        .where("status", "==", "live")
        .get();

    for (const doc of snap.docs) {
        const data = doc.data();
        if (!data.audioUrl) continue;

        const needsProcessing = !data.aiStatus ||
            (options.includeErrors && data.aiStatus === "error");

        if (needsProcessing) {
            results.push(doc);
        }
    }

    // Sort by createdAt desc
    results.sort((a, b) => {
        const aTime = a.data().createdAt?.toMillis?.() || 0;
        const bTime = b.data().createdAt?.toMillis?.() || 0;
        return bTime - aTime;
    });

    // Apply limit
    if (options.limit > 0) {
        return results.slice(0, options.limit);
    }

    return results;
}

async function processReply(doc: admin.firestore.QueryDocumentSnapshot): Promise<boolean> {
    const replyId = doc.id;
    const data = doc.data();

    console.log(`  Processing reply ${replyId} (prompt: ${data.promptId})...`);

    // Mark as pending
    await doc.ref.update({ aiStatus: "pending" });

    const updateData: Record<string, unknown> = {};

    // Run AI enrichment + waveform in parallel
    const [aiResult, peaksResult] = await Promise.allSettled([
        aiService.enrichAudio(data.audioUrl, data.storagePath, true),
        computePeaks(data.audioUrl, data.storagePath),
    ]);

    if (aiResult.status === "fulfilled") {
        Object.assign(updateData, {
            transcription: aiResult.value.transcription,
            sentiment: aiResult.value.sentiment,
            energyLevel: aiResult.value.energyLevel,
            engagementScore: aiResult.value.engagementScore,
            aiLabels: aiResult.value.tags,
            aiSummary: aiResult.value.summary,
            notes: data.notes || aiResult.value.summary, // Don't overwrite existing notes
            aiStatus: "complete",
        });
        console.log(`    AI: ${aiResult.value.sentiment}, score ${aiResult.value.engagementScore}/10, "${aiResult.value.transcription.slice(0, 60)}..."`);
    } else {
        Object.assign(updateData, {
            aiStatus: "error",
            aiError: (aiResult.reason as Error).message || "Unknown error",
        });
        console.error(`    AI ERROR: ${(aiResult.reason as Error).message}`);
    }

    if (peaksResult.status === "fulfilled" && peaksResult.value) {
        updateData.waveformPeaks = peaksResult.value;
        console.log(`    Waveform: ${peaksResult.value.length} bins`);
    } else if (peaksResult.status === "rejected") {
        console.warn(`    Waveform failed: ${(peaksResult.reason as Error).message}`);
    }

    await doc.ref.update(updateData);
    return aiResult.status === "fulfilled";
}

async function main() {
    const options = parseArgs();

    if (!process.env.GEMINI_API_KEY) {
        console.error("Error: GEMINI_API_KEY environment variable is required");
        console.error("Usage: GEMINI_API_KEY=<key> npx tsx scripts/backfill-ai.ts [--dry-run] [--limit N] [--include-errors]");
        process.exit(1);
    }

    console.log("Backfill AI Enrichment");
    console.log("======================");
    console.log(`Mode: ${options.dryRun ? "DRY RUN" : "LIVE"}`);
    console.log(`Limit: ${options.limit || "none"}`);
    console.log(`Include errors: ${options.includeErrors}`);
    console.log("");

    const replies = await getRepliesNeedingBackfill(options);
    console.log(`Found ${replies.length} replies to process.\n`);

    if (replies.length === 0) {
        console.log("Nothing to do!");
        process.exit(0);
    }

    if (options.dryRun) {
        console.log("Replies that would be processed:");
        for (const doc of replies) {
            const data = doc.data();
            const created = data.createdAt?.toDate?.() || new Date(data.createdAt);
            console.log(`  ${doc.id} | prompt: ${data.promptId} | created: ${created.toISOString()} | status: ${data.aiStatus || "none"}`);
        }
        process.exit(0);
    }

    let succeeded = 0;
    let failed = 0;

    for (const doc of replies) {
        try {
            const ok = await processReply(doc);
            if (ok) succeeded++;
            else failed++;
        } catch (err) {
            console.error(`  FATAL error on reply ${doc.id}:`, (err as Error).message);
            failed++;
        }

        // Brief pause between requests to avoid rate limiting
        if (replies.indexOf(doc) < replies.length - 1) {
            await new Promise(r => setTimeout(r, 1000));
        }
    }

    console.log(`\nDone! ${succeeded} succeeded, ${failed} failed out of ${replies.length} total.`);
    process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
});
