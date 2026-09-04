---
status: active
last_validated: 2026-09-03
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
*   **Validation**: Must be a unique handle, formatted as lower-case alphanumeric (including underscores).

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
*   Submits handle and profile updates to `core-api`.
*   Directs the creator to `/dashboard` upon completion.

### Navigation Guards
To prevent creators with incomplete accounts from viewing or creating data, the Next.js router uses a redirection utility:
*   **Guard**: `getRedirectPath` (located in `apps/web/src/lib/navigation.ts`)
*   If a logged-in user lacks a handle or display name, they are automatically redirected to `/onboard` when attempting to access `/dashboard`.
