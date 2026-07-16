---
status: active
last_validated: 2026-07-16
---

# Listener Reply & Verification Flow

This document details the frictionless "One Tap to Record" submission flow for listeners/responders.

---

## 1. Overview
Vox Pop onboarding is designed to be frictionless for responders. Listeners can record audio responses immediately without creating an account or signing in beforehand. Only at the moment of submission does the system verify their identity via phone OTP (SMS), binding the anonymous audio upload to their verified session.

---

## 2. Step-by-Step Flow

```
[ Listener Records Audio ]
            │
            ▼
[ Upload Audio Anonymously ]  --->  POST /api/v1/audio/upload-pending  --->  Returns: pendingId
            │
            ▼
[ Verification Challenge ]    --->  Prompts for phone number (Firebase Phone OTP)
            │
            ▼
[ Session Bind & Submit ]     --->  POST /api/v1/replies with { pendingUploadId: pendingId }
```

### Step 1: Recording & Uploading
1. The listener records their response on a public prompt page or inline embed.
2. Once recording stops, the browser uploads the audio file anonymously.
    *   **Endpoint**: `POST /api/v1/audio/upload-pending` (rate-limited per IP)
    *   **Returns**: `{ success: true, data: { pendingId } }` (10-minute TTL)

### Step 2: Verification Challenge (SMS OTP)
To verify the responder's identity and prevent spam submissions:
1. The listener is prompted to enter their phone number.
2. Firebase Auth sends a verification SMS code.
3. The listener inputs the OTP code to establish a verified session.

> [!NOTE]
> If recording via the **embed widget** (`apps/embed` iframe), the frame redirects the parent browser page to the main app domain (`/@handle/promptId?pending=pendingId`) to perform phone verification. This avoids embedding heavy Firebase Auth SDKs in third-party frames and bypasses iframe cookie restrictions.

### Step 3: Binding the Reply
Once the session is verified:
1. The client completes the submission by sending the `pendingId` to Hono.
    *   **Endpoint**: `POST /api/v1/replies`
    *   **Body**:
        ```json
        {
          "promptId": "prompt-123",
          "pendingUploadId": "pending-upload-456"
        }
        ```
2. The core API resolves the pending upload, binds the audio to the verified user's UID, and creates the `ReplyRecord`.
