---
status: active
last_validated: 2026-12-09
---

# Creator Onboarding Flow

This document details the onboarding process for creators who register an account to manage prompts, replies, and settings. 

---

## 1. Overview
When a creator registers, they are guided through a multi-step onboarding wizard. This flow is managed on the frontend by the `<OnboardingFlow />` component and the `useOnboarding` hook, ensuring that all creators establish their identity and profile before accessing the creator dashboard.

---

## 2. Onboarding Steps

### Step 1: Claim Handle (Identity)
The creator chooses a unique handle/username. This Reserves the handle and defines their public profile URL.

*   **UI Component**: Step 1 in `OnboardingFlow.tsx`
*   **Endpoint**: `POST /api/v1/users/me/handle`
*   **Request Payload**:
    ```json
    { "handle": "username" }
    ```
*   **Validation**: Must be unique, 3–20 characters of `a-z`, `0-9` and `_`. The BFF lowercases it first and refuses reserved names (`HandleValueSchema` in `apps/vox-pop-api/src/lib/handle-validation.ts`).

### Step 2: Complete Profile
The creator sets up their display name and optional bio.

*   **UI Component**: Step 2 in `OnboardingFlow.tsx`
*   **Endpoint**: `PATCH /api/v1/users/me`
*   **Request Payload**:
    ```json
    {
      "displayName": "Brad Thorson",
      "bio": "Podcaster, Creator, Human..."
    }
    ```

---

## 3. Implementation Details

### State Management
*   **Hook**: `useOnboarding` (located at `apps/web/src/hooks/use-onboarding.ts`)
*   Manages the state transitions (`identity` -> `profile`).
*   Submits handle and profile updates to the BFF (`apps/vox-pop-api`) through `authenticatedApi`.
*   Pushes the creator to `/dashboard` upon completion, which `apps/web/next.config.mjs` redirects to the dashboard at `/`.

### Navigation Guards
To prevent creators with incomplete accounts from viewing or creating data, the Next.js router uses a redirection utility:
*   **Guard**: `getRedirectPath` (located in `apps/web/src/lib/navigation.ts`)
*   A logged-in user without a handle is redirected to `/onboard`; one with a handle goes to `/` (the dashboard); a signed-out user goes to `/login`.
