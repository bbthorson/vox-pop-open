# User Onboarding Flow

Vox Pop onboarding is designed to be frictionless, following our "One Tap to Record" philosophy. For listeners, this means they can participate without an account. For creators who want to manage their own prompts, there is a multi-step onboarding process that sets up their identity and profile.

The onboarding process is implemented as a sequence of granular API calls from the frontend, state-managed by the `useOnboarding` hook.

## Onboarding Steps

### 1. Identity (Claim Handle)
The user chooses a unique handle. This establishes their identity in the system.

- **Endpoint:** `POST /api/v1/users/me/handle`
- **Body:** `{ handle: string }`
- **Result:** Reserves the handle and associates it with the user's UID.

### 2. Permissions
The user is prompted to grant necessary browser permissions (Microphone, Notifications). This is purely a frontend step but critical for the functional experience.

### 3. Profile Setup
The user provides their display name and a brief bio.

- **Endpoint:** `PATCH /api/v1/users/me`
- **Body:** `{ displayName: string, bio: string }`

### 4. Enrichment & Intent
The user specifies how they plan to use Vox Pop and optionally provides an RSS feed URL for enrichment.

- **Endpoint:** `PATCH /api/v1/users/me`
- **Body:** `{ usageIntent: string, rssFeedUrl?: string }`

## Technical Implementation

### Frontend Hook: `useOnboarding`
Located at `src/hooks/use-onboarding.ts`, this hook:
- Manages the wizard state machine (`identity` -> `permissions` -> `profile` -> `usage`).
- Handles form submissions and API calls for each step.
- Performs client-side validation (e.g., handle length).
- Handles post-onboarding redirection to the `/dashboard`.

### Navigation Guard
The `getRedirectPath` utility in `src/lib/navigation.ts` ensures that users who haven't completed onboarding (i.e., those without a handle or valid profile) are redirected back to the `/onboard` flow when they try to access the dashboard.
