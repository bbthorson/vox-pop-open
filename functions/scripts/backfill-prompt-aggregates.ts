/**
 * Backfill `PromptDocument` analytics aggregates from existing replies.
 *
 * Recomputes `engagementScoreSum`, `engagementScoreCount`, and
 * `sentimentCounts` for each prompt by reducing over its `status: 'live'`
 * replies that completed AI enrichment (`aiStatus === 'complete'` with both
 * `sentiment` and `engagementScore` set). Writes the reconciled values
 * (overwrite — not increment) so the script is idempotent.
 *
 * Required after PR 1 ships: legacy prompt docs have zero/null aggregates
 * until this runs, so `analytics.avgEngagementScore` reads as `null` and
 * `sentimentBreakdown` as all-zeroes in the UI.
 *
 * Usage:
 *   npx tsx scripts/backfill-prompt-aggregates.ts [--dry-run] [--limit N] [--prompt-id ID]
 *
 * Options:
 *   --dry-run         Log the computed deltas without writing.
 *   --limit N         Process at most N prompts (default: all).
 *   --prompt-id ID    Backfill a single prompt by ID (overrides --limit).
 */

import * as admin from "firebase-admin";

admin.initializeApp({
    storageBucket: "vox-pop-simple.firebasestorage.app",
});
const db = admin.firestore();

interface BackfillOptions {
    dryRun: boolean;
    limit: number;
    promptId: string | null;
}

function parseArgs(): BackfillOptions {
    const args = process.argv.slice(2);
    const options: BackfillOptions = {
        dryRun: args.includes("--dry-run"),
        limit: 0,
        promptId: null,
    };
    const limitIdx = args.indexOf("--limit");
    if (limitIdx !== -1 && args[limitIdx + 1]) {
        options.limit = parseInt(args[limitIdx + 1], 10);
    }
    const idIdx = args.indexOf("--prompt-id");
    if (idIdx !== -1 && args[idIdx + 1]) {
        options.promptId = args[idIdx + 1];
    }
    return options;
}

function sentimentBucket(s: unknown): "positive" | "neutral" | "negative" | null {
    if (s === "Positive") return "positive";
    if (s === "Neutral") return "neutral";
    if (s === "Negative") return "negative";
    return null;
}

interface AggregateResult {
    engagementScoreSum: number;
    engagementScoreCount: number;
    sentimentCounts: { positive: number; neutral: number; negative: number };
}

async function computePromptAggregates(promptId: string): Promise<AggregateResult> {
    const snap = await db.collection("replies")
        .where("promptId", "==", promptId)
        .where("status", "==", "live")
        .get();

    const result: AggregateResult = {
        engagementScoreSum: 0,
        engagementScoreCount: 0,
        sentimentCounts: { positive: 0, neutral: 0, negative: 0 },
    };

    for (const doc of snap.docs) {
        const data = doc.data();
        if (data.aiStatus !== "complete") continue;
        if (typeof data.engagementScore !== "number") continue;
        const bucket = sentimentBucket(data.sentiment);
        if (!bucket) continue;

        result.engagementScoreSum += data.engagementScore;
        result.engagementScoreCount += 1;
        result.sentimentCounts[bucket] += 1;
    }
    return result;
}

async function main() {
    const options = parseArgs();

    console.log("Backfill Prompt Aggregates");
    console.log("==========================");
    console.log(`Mode: ${options.dryRun ? "DRY RUN" : "LIVE"}`);
    console.log(`Limit: ${options.limit || "none"}`);
    console.log(`Prompt ID: ${options.promptId || "(all)"}`);
    console.log("");

    let promptDocs: admin.firestore.QueryDocumentSnapshot[] = [];
    if (options.promptId) {
        const doc = await db.collection("prompts").doc(options.promptId).get();
        if (!doc.exists) {
            console.error(`Prompt ${options.promptId} not found.`);
            process.exit(1);
        }
        // Re-fetch as a QueryDocumentSnapshot-shape via a where query so types match
        promptDocs = [(doc as unknown) as admin.firestore.QueryDocumentSnapshot];
    } else {
        const snap = await db.collection("prompts").get();
        promptDocs = snap.docs;
        if (options.limit > 0) {
            promptDocs = promptDocs.slice(0, options.limit);
        }
    }

    console.log(`Processing ${promptDocs.length} prompt(s).\n`);

    let updated = 0;
    let unchanged = 0;
    let failed = 0;

    for (const promptDoc of promptDocs) {
        const promptId = promptDoc.id;
        try {
            const computed = await computePromptAggregates(promptId);
            const current = promptDoc.data() ?? {};
            const currentSum = current.engagementScoreSum ?? 0;
            const currentCount = current.engagementScoreCount ?? 0;
            const currentCounts = current.sentimentCounts ?? { positive: 0, neutral: 0, negative: 0 };

            const drift =
                currentSum !== computed.engagementScoreSum ||
                currentCount !== computed.engagementScoreCount ||
                currentCounts.positive !== computed.sentimentCounts.positive ||
                currentCounts.neutral !== computed.sentimentCounts.neutral ||
                currentCounts.negative !== computed.sentimentCounts.negative;

            const avg = computed.engagementScoreCount > 0
                ? (computed.engagementScoreSum / computed.engagementScoreCount).toFixed(2)
                : "—";

            if (!drift) {
                unchanged++;
                console.log(`  ${promptId} | unchanged | avg=${avg} | count=${computed.engagementScoreCount} | ${JSON.stringify(computed.sentimentCounts)}`);
                continue;
            }

            console.log(`  ${promptId} | drift | avg=${avg} | count=${computed.engagementScoreCount} | ${JSON.stringify(computed.sentimentCounts)}`);

            if (!options.dryRun) {
                await db.collection("prompts").doc(promptId).update({
                    engagementScoreSum: computed.engagementScoreSum,
                    engagementScoreCount: computed.engagementScoreCount,
                    sentimentCounts: computed.sentimentCounts,
                });
                updated++;
            }
        } catch (err) {
            failed++;
            console.error(`  ${promptId} | FAILED: ${(err as Error).message}`);
        }
    }

    console.log("");
    if (options.dryRun) {
        console.log(`Dry run done. ${promptDocs.length - unchanged - failed} prompt(s) would be updated.`);
    } else {
        console.log(`Done. Updated ${updated}, unchanged ${unchanged}, failed ${failed} of ${promptDocs.length}.`);
    }
    process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
});
