import type { firestore } from "firebase-admin";

/**
 * Address a reply's tier-2 enrichment document
 * (`enrichments/replies/items/{replyId}`) — the sole home of the AI cluster,
 * voice-isolation, and `socialVideo*` fields since Stage 4 of
 * `specs/archive/ai-enrichment-split.md`. See `ReplyEnrichmentRecordSchema` in
 * `packages/shared/types/records.ts` for the field list.
 *
 * Replaces the field-routing `replyEnrichmentDualWrite.ts` helper (deleted
 * 2026-08-06). That helper split a flat update map across the canonical reply
 * and this doc; its last caller only ever passed fields that live here, so the
 * routing was a no-op and the indirection bought nothing.
 *
 * `db` is a parameter rather than a module-level import so this stays a pure
 * path helper with no Firebase singleton of its own — one less thing to unpick
 * whenever `functions/` finally goes behind outbound adapter interfaces
 * (Architecture Drift #1 in `docs/tech-debt.md`).
 */
export function replyEnrichmentRef(
    db: firestore.Firestore,
    replyId: string,
): firestore.DocumentReference {
    return db
        .collection("enrichments")
        .doc("replies")
        .collection("items")
        .doc(replyId);
}
