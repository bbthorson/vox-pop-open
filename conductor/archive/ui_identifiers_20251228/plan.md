# Implementation Plan: Standardized UI Identifiers

Standardize the use of `data-testid` across all major UI components and containers to improve testability and agent observability.

## Phase 1: Global Layout & Navigation [checkpoint: 026aa29]
Focus on the structural bones of the application that persist across views.

- [x] Task: Add `data-testid` to Sidebar components (navigation links, user profile trigger). [abbcd4b]
- [x] Task: Add `data-testid` to Header and Mobile Menu components. [e117d34]
- [x] Task: Add `data-testid` to main layout containers (Dashboard shell, Public shell). [ae948d1]
- [x] Task: Conductor - User Manual Verification 'Global Layout & Navigation' (Protocol in workflow.md) [026aa29]

## Phase 2: Dashboard & Prompt Management [checkpoint: 7930f3c]
Target the core creator experience in the dashboard.

- [x] Task: Add `data-testid` to Prompt List and individual Prompt Card components. [39ae77a]
- [x] Task: Add `data-testid` to "New Prompt" form fields and submit actions. [b5520e9]
- [x] Task: Add `data-testid` to Settings and Profile management views. [f728118]
- [x] Task: Conductor - User Manual Verification 'Dashboard & Prompt Management' (Protocol in workflow.md) [7930f3c]

## Phase 3: Public Recording & Viewer [checkpoint: 9a77ab3]
Target the listener experience and the "One Tap" recording flow.

- [x] Task: Add `data-testid` to the Public Prompt View containers. [6ea8cb4]
- [x] Task: Add `data-testid` to the Audio Recorder controls (Record, Pause, Stop, Submit). [6ea8cb4]
- [x] Task: Add `data-testid` to the Post-Submission/Success states. [6ea8cb4]
- [x] Task: Conductor - User Manual Verification 'Public Recording & Viewer' (Protocol in workflow.md) [9a77ab3]

## Phase 4: E2E Verification [checkpoint: 7e9f076]
Verify that the new identifiers work correctly with our testing framework.

- [x] Task: Update or add a Playwright smoke test that uses `page.getByTestId()` to navigate a core flow. [3019f1e]
- [x] Task: Conductor - User Manual Verification 'E2E Verification' (Protocol in workflow.md) [7e9f076]
