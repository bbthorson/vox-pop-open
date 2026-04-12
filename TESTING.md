# Testing Guide

## Reply Functionality

The "Reply" feature (via `EmbedWidget`) involves a multi-step flow that includes anonymous authentication, file upload to Firebase Storage, and Phone Number verification for identity linking.

### Testing Locally

When testing the Reply flow locally or in a dev environment:

1.  **Anonymous Upload**: The widget will automatically sign you in anonymously to allow audio file uploads.
2.  **Phone Verification**: To verify your identity without receiving a real SMS, use the **Firebase Auth Test Numbers**:
    *   **Phone Number**: `+1 555-555-5555`
    *   **Verification Code**: `123456`

> **Note:** The widget UI will display a tip with these credentials when running in Development mode (`NODE_ENV=development`).

### Environment Setup

Ensure your environment is correctly configured:

1.  **CORS**: Audio uploads will fail if CORS is not configured on your Firebase Storage bucket.
    *   Run `node src/scripts/apply-cors.js` to apply the rules from `cors.json`.
    *   Ensure `cors.json` includes `http://localhost:3000` (or your local port) in the `origin` array.

2.  **Firestore Rules**: Ensure your local emulator or project has the standard Firestore rules deployed, which allow authenticated users (including anonymous ones) to write to `replies/{promptId}/{userId}_...`.

### Troubleshooting

*   **"Credential already in use"**: If you use the test number repeatedly, you might encounter this error if the anonymous user tries to link to an existing phone account. In a real scenario, the user would sign in. For testing, you may need to clear your local storage/cookies to start with a fresh anonymous user, or use a different test number if configured in the Firebase Console.
