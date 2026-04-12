# Track Spec: Master Account Setup

## Overview
This track defines and implements a "Master Account" for Vox Pop. This account will serve dual purposes: acting as the owner for system-generated content (e.g., replies from the homepage widget) and providing a streamlined identity for E2E testing scenarios.

## Functional Requirements
- **Master Account Identity:**
    - A dedicated Firebase User ID (UID) will be designated as the master account's UID.
    - A reserved public handle (e.g., `@voxpop`) will be associated with this master UID.
- **Widget Reply Ownership:** Any replies submitted through the embedded widget on the homepage (or other unauthenticated contexts) will be programmatically assigned to the master account's UID.
- **E2E Test Account:** The master account's credentials (UID/email/phone, if applicable) will be configurable for use with the existing `/api/auth/e2e-login` endpoint to facilitate simplified authentication for end-to-end tests.

## Non-Functional Requirements
- **Security:** The master account's credentials for E2E testing should not bypass production authentication mechanisms. Leveraging existing test endpoints is key.
- **Configurability:** The master account's UID should be configurable via environment variables (e.g., `FIREBASE_MASTER_ACCOUNT_UID`).

## Acceptance Criteria
- [ ] A clear, configurable mechanism exists to define the Firebase UID for the master account.
- [ ] Replies submitted via the anonymous widget are linked to the master account's UID in Firestore.
- [ ] E2E tests can successfully authenticate as the master account using the `/api/auth/e2e-login` endpoint.
- [ ] The reserved handle (e.g., `@voxpop`) is associated with the master account.

## Out of Scope
- Implementing a full-fledged "admin dashboard" for this master account at this stage.
- Any UI for managing the master account (configuration will be environment-driven).
