# Track Spec: Enhance Prompt Management

## Overview
This track focuses on improving the creator experience by providing tools to manage their prompts. Specifically, it introduces the ability to **Archive** (soft deactivate) and **Delete** (soft delete) prompts directly from the creator dashboard.

## Requirements

### 1. Backend & Data Model
- **Prompt Status:** The `PromptRecord` status field should be extended to support a `deleted` state.
- **Service Layer:** Update `PromptService` to include a `deletePrompt` method that performs a soft delete.
- **API Endpoints:**
    - `PATCH /api/prompts/[promptId]/status`: Should continue to handle 'live' and 'archived'.
    - `DELETE /api/prompts/[promptId]`: Endpoint for soft-deleting a prompt.

### 2. Dashboard UI
- **Action Menu:** Each prompt in the dashboard list should have a dropdown menu (ellipsis icon) providing:
    - **Archive/Unarchive**: Toggle between 'live' and 'archived' status.
    - **Delete**: Soft delete the prompt.
- **Confirmation:** A destructive action like "Delete" must require user confirmation via a dialog.
- **Filtering:** The dashboard should by default hide `deleted` prompts. Archived prompts should be visually distinguished.

## Technical Implementation Notes
- **Archive Logic:** Use the existing `status` field in Firestore (`status: 'archived'`).
- **Delete Logic:** We will implement a **Soft Delete**.
    1. Update the `PromptRecord` status to `deleted`.
    2. Ensure `getPromptsForUser` excludes `deleted` prompts by default.
- **Optimistic UI:** When a prompt is archived or deleted, the dashboard should update immediately to reflect the change.

