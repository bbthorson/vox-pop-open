import "./admin";

// Reply/prompt Firestore triggers were removed 2026-07-21: they fired on the
// `replies/`/`prompts/` collections, which nothing writes to post-greenfield
// (replies/prompts are Antiphony posts; reply enrichment runs in the BFF pull
// pipeline). See tech-debt #8b, archived to
// docs/archive/tech-debt-resolved-2026H1.md, and docs/tech-debt.md § Drift #1.
//
// `generateSocialVideo` went the same way 2026-08-14, and for the same reason
// one step further along: it read `prompts/{id}` and `replies/{id}` directly, so
// once canonical posts moved to Antiphony it could not resolve either entity.
// Its last client (`apps/web` `use-video-generation.ts`) was already gone, so
// nothing had called it for some time. Video stays an app-tier concern if it
// comes back — see `docs/features.yaml` § `enrichment.social-video`.
export * from "./triggers/organizations";
// Exports BOTH `audioRendition` (canonical) and `telephonyAudio` (the alias
// Twilio's `<Play>` URLs still point at). See that file for why the old name
// has to survive the rename.
export * from "./http/audioRendition";
