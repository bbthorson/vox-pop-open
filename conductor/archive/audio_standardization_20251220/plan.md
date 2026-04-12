# Track Plan: Standardize Audio Formats & Fix MIME Types

## Phase 1: Storage Path & Metadata Fixes [checkpoint: 363aceb]
- [x] Task: Update `src/lib/storage-client.ts` to use `.webm` for prompts e6a7529
- [x] Task: Update `src/hooks/use-prompt-creation.ts` to use correct MIME types 87b2a21
- [x] Task: Conductor - User Manual Verification 'Phase 1: Storage Path & Metadata Fixes' (Protocol in workflow.md) 363aceb

## Phase 2: Verification & Cleanup [checkpoint: d76207f]
- [x] Task: Verify `UnifiedAudioPlayer` playback with explicit WebM 5083f13
- [x] Task: Audit `EmbedWidget.tsx` for any remaining hardcoded extensions 5083f13
- [x] Task: Conductor - User Manual Verification 'Phase 2: Verification & Cleanup' (Protocol in workflow.md) d76207f

