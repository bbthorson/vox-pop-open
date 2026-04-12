# Upload Scanning Plan

## Problem

Audio file uploads are validated for MIME type and size but not scanned for malware or malicious content. A threat actor could upload a crafted file that passes MIME checks but contains executable payloads.

## Risk Assessment

Low-medium for a beta audio app: files are only served for browser playback (not execution), and the Storage rules restrict writes to authenticated users. However, as the platform grows, scanning becomes important for trust and compliance.

## Recommended Approach: Cloud Storage + Cloud Functions Trigger

Google Cloud provides a native integration path using Cloud Storage event triggers and the Cloud Data Loss Prevention (DLP) API or a ClamAV container.

### Option A: Cloud Functions + ClamAV (Recommended)

1. **Cloud Function trigger** on `finalize` events for the Storage bucket
2. Function runs ClamAV scan via a sidecar container or pre-built image
3. On detection: delete the file, update the Firestore document status to `quarantined`, notify the user
4. On pass: update status to `scanned`

**Pros:** Full control, no per-scan cost, works offline
**Cons:** ClamAV container adds cold start latency, signature updates needed

### Option B: VirusTotal API

1. Same Cloud Function trigger
2. Upload file hash to VirusTotal API for reputation check
3. If unknown, upload file for full scan (async — poll for result)

**Pros:** Broad malware database, minimal infrastructure
**Cons:** Per-scan API cost, external dependency, file content leaves your infra

### Option C: Google Cloud DLP API

1. Cloud Function trigger inspects file metadata and content
2. DLP can detect PII in audio transcriptions (bonus)
3. Less suited for binary malware detection

**Pros:** Native GCP, good for PII compliance
**Cons:** Not designed for malware detection

## Implementation Plan (Option A)

### Phase 1: Async Scanning

1. Add `scanStatus` field to prompt/reply schemas: `pending | scanning | clean | quarantined`
2. Create Cloud Function `onFileUpload` triggered by `google.cloud.storage.object.v1.finalized`
3. Function downloads file to `/tmp`, runs ClamAV scan
4. Updates Firestore document with scan result
5. If quarantined: deletes file from Storage, logs incident

### Phase 2: Blocking (Optional)

1. Upload API returns `scanStatus: 'pending'` instead of final URL
2. Client polls for scan completion before allowing playback
3. Adds latency but prevents serving unscanned content

## Files Affected

- `functions/src/triggers/` — New onFileUpload trigger
- `packages/shared/types/` — Add `scanStatus` to schemas
- `apps/web/src/services/storage.ts` — Set initial `scanStatus: 'pending'`
- `apps/web/src/components/` — Show scanning indicator if status is pending

## Cost Estimate

ClamAV on Cloud Functions: ~$0/scan (compute cost only, included in free tier for low volume). VirusTotal: free tier allows 500 lookups/day, paid for more.
