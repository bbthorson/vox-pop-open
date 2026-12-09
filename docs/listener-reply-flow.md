---
status: active
last_validated: 2026-12-09
---

# Listener Reply & Verification Flow

This document details the frictionless "One Tap to Record" submission flow for listeners/responders.

---

## 1. Overview
Vox Pop onboarding is designed to be frictionless for responders. Listeners can record audio responses immediately without creating an account or signing in beforehand. Only at the moment of submission does the system verify their identity via phone OTP (SMS), binding the anonymous audio upload to their verified session.

---

## 2. Step-by-Step Flow

There are two doors, and they differ only in *when* the bytes leave the browser.

**On-domain** (the prompt page on `apps/public`, `voxpop.audio/@handle/promptId`):

```
[ Listener Records Audio ]           (held in the browser)
            │  taps submit
            ▼
[ Verification Challenge ]    --->  POST /api/v1/auth/otp/send, /verify  (Twilio Verify via the BFF)
            │
            ▼
[ Upload ]                    --->  POST /api/v1/audio/upload (with parentPostId)  --->  Returns: atproto blob ref
            │
            ▼
[ Submit ]                    --->  POST /api/v1/replies with { parentPostId, text: '', embed }
```

**Embed widget** (`apps/embed`, an iframe on a third-party site):

```
[ Listener Records Audio ]
            │
            ▼
[ Upload Anonymously ]        --->  POST /api/v1/audio/upload-pending  --->  Returns: pendingId
            │  iframe redirects the top frame to /@handle/promptId?pending=<pendingId>
            ▼
[ Verification Challenge ]    --->  POST /api/v1/auth/otp/send, /verify  (on the prompt page)
            │
            ▼
[ Session Bind & Submit ]     --->  POST /api/v1/replies with { parentPostId, pendingUploadId }
```

### Step 1: Recording & Uploading
1. The listener records their response on a public prompt page or inline embed.
2. **On-domain**, the recording stays in the browser until the listener is verified;
   `ReplyDot` (`packages/brand-ui/src/components/ReplyDot.tsx`) asks for auth on submit, then
   uploads to `POST /api/v1/audio/upload`, which brokers the bytes to Antiphony and returns a
   blob ref. The upload names the prompt in `parentPostId`, so the audio is stored in that
   prompt's private reply space (`apps/vox-pop-api/src/lib/reply-space.ts`). The embed's
   pending upload carries the same `parentPostId`, checked against Antiphony before staging.
3. **In the embed**, the iframe cannot complete OTP (third-party cookie and storage
   restrictions), so it stages the bytes anonymously:
    *   **Endpoint**: `POST /api/v1/audio/upload-pending` (`RATE_LIMITS.sensitive`, per IP)
    *   **Returns**: `{ success: true, data: { pendingId } }` (10-minute TTL — `apps/vox-pop-api/src/lib/pending-uploads.ts`)

### Step 2: Verification Challenge (SMS OTP)
To verify the responder's identity and prevent spam submissions:
1. The listener is prompted to enter their phone number (`AuthGateSheet` in `apps/public`).
2. The BFF sends the code through **Twilio Verify** (`POST /api/v1/auth/otp/send`,
   `apps/vox-pop-api/src/adapters/inbound/rest/auth-otp.ts`); bot mitigation is per-IP and
   per-number rate limits plus an optional Cloudflare Turnstile check, all server-side.
3. The listener enters the code (`POST /api/v1/auth/otp/verify`) and receives a
   responder-audience session JWT (12-hour TTL, no refresh token), held by
   `packages/web-auth/lib/auth/http-otp-adapter.ts`.

> [!NOTE]
> The embed widget redirects the parent page to the prompt page (`/@handle/promptId?pending=pendingId`) for this step. That keeps phone verification and the session on a first-party origin and out of third-party frames.

### Step 3: Binding the Reply
Once the session is verified, the client submits to the BFF:
*   **Endpoint**: `POST /api/v1/replies`
*   **Body** (embed path):
    ```json
    {
      "parentPostId": "<antiphony post id of the prompt>",
      "pendingUploadId": "pend_…"
    }
    ```
    On-domain, the body carries `embed` (the blob ref from Step 1) instead of `pendingUploadId`.

The BFF resolves the pending upload (if any), writes the reply post to Antiphony under the
app DID with the replier as an opaque uid, and runs the post-create follow-ups (People
rollup, reply count, the enrichment `pending` mark).
