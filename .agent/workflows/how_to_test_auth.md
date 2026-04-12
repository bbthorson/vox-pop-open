---
description: How to test authentication using the Dev Login flow
---
# How to Test Authentication (Dev Login)

This workflow describes how to bypass SMS/Email authentication for local development and testing using the Dev Login flow.

## Prerequisites

1.  **Firebase Emulators**: You must be running the Firebase Auth Emulator.
2.  **Environment Variable**: `NEXT_PUBLIC_USE_FIREBASE_EMULATOR` must be set to `true`.

## Steps

### 1. Start the Emulators and Dev Server

You generally need two terminal windows.

**Terminal 1 (Emulators):**
```bash
npm run dev:emulators
```
*Wait for the emulators to fully start (Localhost: 4000, etc.)*

**Terminal 2 (Next.js):**
```bash
npm run dev
```

### 2. Access the Dev Login Page

1.  Open your browser to [http://localhost:3000/dev-login](http://localhost:3000/dev-login).
2.  You should see a "Dev Environment Login" card.

### 3. Login

1.  Click the **"Login as Dev User"** button.
2.  If successful, you will be redirected to the `/dashboard`.
3.  You are now logged in as `@devtester` (UID: `dev-test-user-001`).

### Troubleshooting

*   **Error: "Dev login endpoint not found"**:
    *   Ensure `NEXT_PUBLIC_USE_FIREBASE_EMULATOR=true` is set in your `.env.local` or environment.
    *   Ensure the emulators are actually running (check Terminal 1).
*   **Infinite Loading**:
    *   Check the browser console for network errors.
    *   Ensure the Next.js backend can reach the Firebase Emulators (default ports).

## AI Agent Usage

If you are an AI agent trying to verify authentication:
1.  Use the `open_browser` tool to navigate to `/dev-login`.
2.  Click the login button.
3.  Verify redirection to `/dashboard`.
