# Implementation Plan: Audio Transcription & AI Enrichment

This plan outlines the steps to implement a unified AI transcription and enrichment pipeline for both Prompts and Replies using Gemini 1.5 Flash.

## Phase 1: Schema & Type Standardization [checkpoint: b128184]
Standardize the AI enrichment fields in the shared data model to ensure consistency across the application.

- [x] Task: Update `ReplyRecordSchema` in `shared/types/records.ts` [af02c3c]
    - [x] Sub-task: Write unit tests to verify Zod validation for new AI fields (aiStatus, aiSummary, etc.)
    - [x] Sub-task: Implement AI fields as optional properties in the schema
- [x] Task: Update `PromptRecordSchema` in `shared/types/records.ts` [af02c3c]
    - [x] Sub-task: Write unit tests to verify Zod validation for new AI fields
    - [x] Sub-task: Implement AI fields as optional properties in the schema
- [x] Task: Conductor - User Manual Verification 'Phase 1: Schema & Type Standardization' (Protocol in workflow.md)

## Phase 2: Transcription Service Logic [checkpoint: 0009e25]
Extract and refactor the transcription logic into a reusable service within Cloud Functions.

- [x] Task: Create AI Enrichment Service in `functions/src/services/aiService.ts` [a06aaa1]
    - [x] Sub-task: Write unit tests for the service (mocking Vertex AI response)
    - [x] Sub-task: Implement `processTranscription` function that handles GCS path resolution and Gemini API calls
    - [x] Sub-task: Ensure the service uses `audio/webm` MIME type for Vertex AI
- [x] Task: Conductor - User Manual Verification 'Phase 2: Transcription Service Logic' (Protocol in workflow.md)

## Phase 3: Cloud Function Triggers [checkpoint: 974438b]
Connect the Firestore triggers to the new AI service to automate enrichment.

- [x] Task: Refactor `transcribeAndScore` for Replies in `functions/src/index.ts` [0de9900]
    - [x] Sub-task: Write integration test for the reply trigger (using emulator)
    - [x] Sub-task: Update trigger to use the new `aiService`
- [x] Task: Implement `onPromptCreated` Trigger for Transcription [0de9900]
    - [x] Sub-task: Write integration test for the prompt trigger (using emulator)
    - [x] Sub-task: Implement trigger in `functions/src/index.ts` to call `aiService` when a new prompt has audio
- [x] Task: Conductor - User Manual Verification 'Phase 3: Cloud Function Triggers' (Protocol in workflow.md)

## Phase 4: Final Integration & Cleanup [checkpoint: 683f96e]
Finalize the implementation and ensure high code quality.

- [x] Task: Verify UI Visibility [67ded4c]
    - [x] Sub-task: Confirm transcription displays in Dashboard for both Prompts and Replies
- [x] Task: Code Review & Documentation [fbc3d3e]
    - [x] Sub-task: Ensure >80% coverage for new logic
    - [x] Sub-task: Update `docs/DATA_MODEL.md` if necessary
- [x] Task: Conductor - User Manual Verification 'Phase 4: Final Integration & Cleanup' (Protocol in workflow.md)
