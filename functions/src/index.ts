import "./admin";

// Reply/prompt Firestore triggers were removed 2026-07-21: they fired on the
// `replies/`/`prompts/` collections, which nothing writes to post-greenfield
// (replies/prompts are Antiphony posts; reply enrichment runs in the BFF pull
// pipeline). See tech-debt #8b, archived to
// docs/archive/tech-debt-resolved-2026H1.md, and docs/tech-debt.md § Drift #1.
export * from "./triggers/organizations";
export * from "./callable/generateVideo";
// Exports BOTH `audioRendition` (canonical) and `telephonyAudio` (the alias
// Twilio's `<Play>` URLs still point at). See that file for why the old name
// has to survive the rename.
export * from "./http/audioRendition";
