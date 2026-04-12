# Implementation Plan: Master Account Setup

This plan outlines the steps to define and implement a "Master Account" within Vox Pop.

## Phase 1: Configuration & Identity

- [x] Task: Define `FIREBASE_MASTER_ACCOUNT_UID` environment variable. [a74d1c9]
- [x] Task: Create a new Firebase user for the master account (if one doesn't already exist). [done]
- [x] Task: Assign a reserved handle (e.g., `@voxpop`) to the master account's user profile in Firestore. [done]
- [x] Task: Conductor - User Manual Verification 'Configuration & Identity' (Protocol in workflow.md)

## Phase 2: Widget Integration

- [x] Task: Identify the Cloud Function or API endpoint responsible for processing replies from the embedded widget.
  - *Identified: `/api/replies`.*
- [x] Task: Ensure `EmbedWidget.tsx` enforces phone number collection for anonymous users.
  - *Verified: Widget checks `!user.isAnonymous` before sending. If anonymous, triggers OTP flow.*
- [x] Task: Ensure API preserves the authenticated user ID (Listener) as the reply author.
  - *Verified: API uses `getAuthenticatedUid` directly.*
- [x] Task: Conductor - User Manual Verification 'Widget Integration' (Protocol in workflow.md)

## Phase 3: E2E Test Setup

- [x] Task: Document how to configure Playwright tests to use the `FIREBASE_MASTER_ACCOUNT_UID`.
- [x] Task: Implement a sample Playwright test that logs in as the master account.
- [x] Task: Conductor - User Manual Verification 'E2E Test Setup' (Protocol in workflow.md)
