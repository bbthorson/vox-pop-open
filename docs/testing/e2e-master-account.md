# E2E Testing with Master Account

To test features requiring the Master Account (e.g., system ownership), we use a programmatic login flow that bypasses the UI.

## Prerequisites

1.  **Environment Variable:** Ensure `FIREBASE_MASTER_ACCOUNT_UID` is set.
2.  **Test Environment:** The application must be running with `NODE_ENV=test` to expose the `/api/auth/e2e-login` endpoint.
    - *Note:* standard `next dev` forces `development`. For robust E2E testing, consider running against a production build or modifying the `webServer` command in `playwright.config.ts`.

## Login Flow

1.  **Get Custom Token:**
    POST `/api/auth/e2e-login` with `{ uid: process.env.FIREBASE_MASTER_ACCOUNT_UID }`.
    Response: `{ token: "..." }`

2.  **Exchange for ID Token:**
    Use Google Identity Toolkit API to exchange the custom token for an ID token.
    *Endpoint:* `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=[API_KEY]`

3.  **Set Session Cookie:**
    POST `/api/auth/session` with `Authorization: Bearer [ID_TOKEN]`.
    This sets the `__session` cookie.

## Playwright Implementation

See `e2e/master-account.spec.ts` for a reference implementation.
