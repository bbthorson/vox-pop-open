# Track Spec: Audit & Align: Security, API, and AT Proto

## Overview
This track addresses three strategic pillars:
1.  **Firebase Security:** Ensuring `firestore.rules` and `storage.rules` correctly enforce our application logic, especially for audio uploads/reads.
2.  **Public API Readiness:** Verifying that our API design supports third-party clients (Bearer tokens) alongside the current first-party Next.js session cookies.
3.  **AT Protocol Alignment:** Reviewing the data model to ensure it remains compatible with future AT Protocol adoption (Lexicons).

## Requirements

### 1. Firebase Security Rules Audit
- **Storage Rules:**
    - **Uploads:** Only authenticated users can upload.
    - **Reads:** Audio files should generally be public (read-only) if they are part of a public prompt/reply, but we need to verify the path structure matches the rules.
    - **Validation:** Enforce MIME types (`audio/*`) and file size limits (e.g., 50MB).
- **Firestore Rules:**
    - **Records:** Strict validation of schemas in rules (using `request.resource.data`).
    - **Ownership:** Users can only modify their own data.
    - **Indexes:** Ensure queries used in the app are supported.

### 2. API Authentication Strategy
- **Hybrid Auth:** The API middleware must support **BOTH**:
    - `__session` cookie (for Next.js App Router UI).
    - `Authorization: Bearer <token>` header (for future third-party clients/mobile apps).
- **Documentation:** The API docs should explicitly mention how to authenticate via Bearer token.

### 3. AT Protocol Compatibility Check
- **Data Model Review:**
    - Are we storing data in a way that maps to AT Proto "Records"? (Yes, we already split Records vs Views).
    - Do our URIs/IDs allow for eventual migration to decentralized DIDs? (We use UIDs now, but should ensure we don't hardcode them into inseparable logic).
- **Lexicon Alignment:**
    - Draft a hypothetical `com.voxpop.audio.prompt` and `com.voxpop.audio.reply` Lexicon to verify our current schemas match the required fields.

## Technical Implementation Notes
- **Storage Paths:** Currently using `prompts/{promptId}/{userId}/{filename}` or similar. Rules must match this.
- **AT Proto:** We are NOT migrating to AT Proto yet. We are *aligning* to ensure we don't paint ourselves into a corner.

