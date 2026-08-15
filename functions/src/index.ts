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
// `onOrgMembershipChanged` was folded into the BFF 2026-08-14 — Phase A step 2
// of specs/future/cloudflare-migration.md. It rebuilt a user's `orgMemberships`
// map and org custom claims after any write to
// `organizations/{orgId}/members/{userId}`; the BFF performs every one of those
// writes, so it now does the rebuild inline and immediately
// (`adapters/outbound/firebase/org-membership-sync.ts`) instead of eventually.
//
// That was the last export here needing a Firebase runtime — it was an
// Eventarc-backed Firestore trigger, and there is no such thing without
// Firestore. What remains is a plain HTTP GET that lives here only because it
// needs ffmpeg, which it would need anywhere.
//
// Exports BOTH `audioRendition` (canonical) and `telephonyAudio` (the alias
// Twilio's `<Play>` URLs still point at). See that file for why the old name
// has to survive the rename.
export * from "./http/audioRendition";
