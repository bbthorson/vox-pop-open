# Track Spec: Standardize Audio Formats & Fix MIME Types

## Overview
This track fixes the "Format Lying" issue where WebM audio blobs were being saved with .wav extensions and incorrect MIME types. We will standardize on `audio/webm` for all internal recording and storage to ensure reliable cross-browser playback.

## Requirements

### 1. Storage Path Standardization
- **Prompts:** Update `getPromptStoragePath` in `src/lib/storage-client.ts` to use the `.webm` extension instead of `.wav`.
- **Consistency:** Ensure both prompts and replies consistently use `.webm`.

### 2. MIME Type Correction
- **Upload Logic:** Update `src/hooks/use-prompt-creation.ts` to stop overriding the MIME type to `audio/wav`. Use the natural blob type (`audio/webm`).
- **Storage Metadata:** Ensure all uploads have the correct `contentType: 'audio/webm'` metadata in Firebase Storage.

### 3. Playback Verification
- **UnifiedAudioPlayer:** Confirm that `wavesurfer.js` correctly identifies and renders the `.webm` files.
- **Safari Compatibility:** Verify that WebM files play correctly on Safari (using standard browser support).

## Technical Implementation Notes
- **WebM Support:** Modern browsers (including Safari 14+) support WebM/Opus. This is a safe container for web-first audio.
- **Migration:** Existing `.wav` files in storage (which are actually WebM) will continue to work because browsers often sniff the content, but new files will be correctly labeled.

